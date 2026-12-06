use crate::{engine, models::{Job, JobPatch}, postprocess, state::AppState, youtube};
use anyhow::{anyhow, Result};
use crate::clock::unix_timestamp;
use serde_json::{json, Value};
use std::{collections::HashMap, time::{Duration,Instant}};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use url::Url;

pub fn spawn_runner(mut rx:mpsc::UnboundedReceiver<String>, state:AppState, app:AppHandle){
    // setup() runs on Tauri's main thread, not inside an entered Tokio context.
    // Spawning through Tauri's runtime avoids `there is no reactor running` at startup.
    tauri::async_runtime::spawn(async move {
        // Wake messages are hints, not FIFO scheduling decisions. Persisted
        // priority and host fairness decide which queued job starts next.
        let mut enabled=state.settings.read().auto_start_queue;
        let mut ticker=tokio::time::interval(Duration::from_millis(800));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                message=rx.recv()=>{if message.is_none(){break;}enabled=true;}
                _=ticker.tick()=>{}
            }
            if !enabled {continue;}
            let settings=state.settings.read().clone();
            let max_active=settings.max_active_jobs.clamp(1,16);
            let max_per_host=settings.max_jobs_per_host.clamp(1,8);
            let running_ids:Vec<String>=state.controls.lock().keys().cloned().collect();
            if running_ids.len()>=max_active {continue;}
            let mut active_hosts:HashMap<String,usize>=HashMap::new();
            for id in &running_ids {
                if let Ok(Some(job))=state.db.get_job(id) {
                    *active_hosts.entry(job_origin(&job)).or_default()+=1;
                }
            }
            let Ok(ready)=state.db.queued_jobs(1024) else {continue;};
            let mut slots=max_active-running_ids.len();
            for job in ready {
                if slots==0 {break;}
                if state.controls.lock().contains_key(&job.id) {continue;}
                let origin=job_origin(&job);
                if active_hosts.get(&origin).copied().unwrap_or(0)>=max_per_host {continue;}
                if state.db.update_job(&job.id,&JobPatch{status:Some("starting".into()),error:Some(None),..Default::default()}).is_err(){continue;}
                emit(&state,&app,&job.id);
                let token=CancellationToken::new();
                state.controls.lock().insert(job.id.clone(),token.clone());
                *active_hosts.entry(origin).or_default()+=1;
                slots-=1;
                let st=state.clone();let ah=app.clone();
                tokio::spawn(async move {
                    let result=run_one(st.clone(),ah.clone(),job.clone(),token.clone()).await;
                    st.controls.lock().remove(&job.id);
                    if let Err(err)=result {
                        let current=st.db.get_job(&job.id).ok().flatten();
                        let status=current.as_ref().map(|j|j.status.as_str()).unwrap_or("failed");
                        if !matches!(status,"paused"|"cancelled"|"failed") {
                            let _=st.db.update_job(&job.id,&JobPatch{status:Some("failed".into()),speed_bps:Some(0),eta_seconds:Some(0),completed_at:Some(None),error:Some(Some(clean_error(&err.to_string()))),..Default::default()});
                            emit(&st,&ah,&job.id);
                        }
                    }
                    // Dispatch the next eligible job immediately instead of
                    // waiting for the next scheduler tick.
                    let _=st.queue_tx.send(String::new());
                });
            }
        }
    });
}

fn job_origin(job:&Job)->String {
    if job.kind=="telegram" {
        return format!("telegram:{}",job.metadata.get("account_id").and_then(Value::as_str).unwrap_or("default"));
    }
    Url::parse(&job.source_url).ok()
        .and_then(|u|u.host_str().map(|h|h.to_ascii_lowercase()))
        .unwrap_or_else(||job.kind.clone())
}

async fn run_one(state:AppState,app:AppHandle,job:Job,cancel:CancellationToken)->Result<()> {
    let id=job.id.clone();
    let result=match job.kind.as_str() {
        "http"=>engine::http::run_http_job(state.clone(),app.clone(),job,cancel).await,
        "youtube" | "media"=>youtube::run_job(state.clone(),app.clone(),job,cancel).await,
        "telegram"=>run_telegram_job(state.clone(),app.clone(),job,cancel).await,
        other=>Err(anyhow!("Unsupported job kind: {other}")),
    };
    result?;
    postprocess::after_success(&state,&app,&id).await?;
    Ok(())
}

async fn run_telegram_job(state:AppState,app:AppHandle,job:Job,cancel:CancellationToken)->Result<()> {
    let account_id=job.metadata.get("account_id").and_then(Value::as_str).ok_or_else(||anyhow!("Telegram account is missing"))?;
    let peer_id=job.metadata.get("peer_id").and_then(Value::as_i64).ok_or_else(||anyhow!("Telegram peer is missing"))?;
    let message_id=job.metadata.get("message_id").and_then(Value::as_i64).ok_or_else(||anyhow!("Telegram message is missing"))?;
    let account=state.db.account(account_id)?.ok_or_else(||anyhow!("Telegram account no longer exists"))?;
    let settings=state.settings.read().clone();
    let output_dir=if job.output_path.is_empty(){settings.download_dir.clone()}else{job.output_path.clone()};
    tokio::fs::create_dir_all(&output_dir).await?;
    state.db.update_job(&job.id,&JobPatch{status:Some("downloading".into()),error:Some(None),..Default::default()})?; emit(&state,&app,&job.id);
    let account_json=serde_json::to_value(&account)?;
    let params=json!({"account":account_json,"peer_id":peer_id,"message_id":message_id,"source_kind":job.metadata.get("source_kind").and_then(Value::as_str).unwrap_or("message"),"asset_index":job.metadata.get("asset_index").and_then(Value::as_i64).unwrap_or(-1),"expected_media_id":job.metadata.get("expected_media_id").and_then(Value::as_str),"output_dir":output_dir,"proxy_url":if settings.proxy_enabled{settings.proxy_url}else{String::new()}});
    let (ptx,mut prx)=mpsc::unbounded_channel();
    let bridge=state.telegram.clone();
    let mut rpc=Box::pin(bridge.rpc_with_progress_cancellable("download_media",params,Some(ptx),cancel.clone()));
    let result:Value;
    let mut last_sample: Option<(i64, Instant)> = None;
    let mut speed = 0.0f64;
    loop {
        tokio::select! {
            v=&mut rpc=>{result=v?;break;}
            Some(p)=prx.recv()=>{
                let current=p.get("current").and_then(Value::as_i64).unwrap_or(0);
                let total=p.get("total").and_then(Value::as_i64).unwrap_or(0);
                let progress=if total>0{current as f64*100.0/total as f64}else{0.0};
                if let Some((previous, time)) = last_sample {
                    let instant = current.saturating_sub(previous).max(0) as f64 / time.elapsed().as_secs_f64().max(0.001);
                    speed = if speed == 0.0 { instant } else { 0.3 * instant + 0.7 * speed };
                }
                last_sample = Some((current,Instant::now()));
                let eta = if speed > 0.0 && total > current { ((total-current) as f64 / speed) as i64 } else { 0 };
                state.db.update_job(&job.id,&JobPatch{progress:Some(progress),downloaded_bytes:Some(current),total_bytes:Some(total),speed_bps:Some(speed as i64),eta_seconds:Some(eta),..Default::default()})?; emit(&state,&app,&job.id);
            }
        }
    }
    let path=result.get("path").and_then(Value::as_str).unwrap_or(&output_dir).to_string();
    let size=result.get("size").and_then(Value::as_i64).unwrap_or(0);
    state.db.update_job(&job.id,&JobPatch{status:Some("completed".into()),progress:Some(100.0),downloaded_bytes:Some(size),total_bytes:Some(size),output_path:Some(path),completed_at:Some(Some(unix_timestamp())),speed_bps:Some(0),eta_seconds:Some(0),error:Some(None),..Default::default()})?; emit(&state,&app,&job.id); Ok(())
}

pub fn send_queued(state:&AppState){
    if state.db.queued_jobs(1).is_ok_and(|jobs|!jobs.is_empty()) {
        let _=state.queue_tx.send(String::new());
    }
}

pub fn pause(state:&AppState,id:&str)->Result<()> {
    if let Some(token)=state.controls.lock().get(id){token.cancel();}
    state.db.update_job(id,&JobPatch{status:Some("paused".into()),speed_bps:Some(0),eta_seconds:Some(0),..Default::default()})?; Ok(())
}
pub fn cancel(state:&AppState,id:&str)->Result<()> {
    if let Some(token)=state.controls.lock().get(id){token.cancel();}
    state.db.update_job(id,&JobPatch{status:Some("cancelled".into()),speed_bps:Some(0),eta_seconds:Some(0),..Default::default()})?; Ok(())
}
pub fn resume(state:&AppState,id:&str)->Result<()> {state.db.update_job(id,&JobPatch{status:Some("queued".into()),error:Some(None),..Default::default()})?;state.queue_tx.send(id.to_string()).map_err(|_|anyhow!("queue runner stopped"))?;Ok(())}
pub fn retry(state:&AppState,id:&str)->Result<()> {resume(state,id)}

fn clean_error(s:&str)->String{s.lines().take(24).collect::<Vec<_>>().join("\n")}
fn emit(state:&AppState,app:&AppHandle,id:&str){if let Ok(Some(j))=state.db.get_job(id){let _=app.emit("job-update",j);}}

pub fn make_telegram_metadata(account_id:&str,peer_id:i64,message_id:i64)->Value{json!({"account_id":account_id,"peer_id":peer_id,"message_id":message_id})}

// Keep ordinary message identities compatible with existing queue/history rows.
pub fn telegram_source_url(account_id:&str, peer_id:i64, message_id:i64, source:&str, asset:i64)->String {
    if source == "message" && asset == -1 { format!("tg://{account_id}/{peer_id}/{message_id}") }
    else { format!("tg://{account_id}/{peer_id}/{source}/{message_id}/{asset}") }
}
