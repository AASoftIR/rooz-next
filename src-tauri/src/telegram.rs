use crate::tools::resource_tool;
use anyhow::{anyhow, Context, Result};
use parking_lot::Mutex as ParkingMutex;
use serde_json::{json, Value};
use std::{collections::HashMap, process::Stdio, sync::{Arc, atomic::{AtomicU64, Ordering}}, time::Duration};
use tauri::AppHandle;
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::{Child, ChildStdin, Command}, sync::{Mutex, mpsc, oneshot}};
use tokio_util::sync::CancellationToken;

struct ProcessState {
    child: Child,
    stdin: ChildStdin,
}

pub struct TelegramBridge {
    app: AppHandle,
    process: Mutex<Option<ProcessState>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    progress: Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<Value>>>>,
    seq: AtomicU64,
    last_stderr: Arc<ParkingMutex<Vec<String>>>,
}

impl TelegramBridge {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            process: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            progress: Arc::new(Mutex::new(HashMap::new())),
            seq: AtomicU64::new(1),
            last_stderr: Arc::new(ParkingMutex::new(Vec::new())),
        }
    }

    async fn ensure_process(&self) -> Result<()> {
        let mut guard = self.process.lock().await;
        if let Some(proc) = guard.as_mut() {
            if proc.child.try_wait()?.is_none() { return Ok(()); }
            *guard = None;
        }
        let worker = resource_tool(&self.app, "telegram-worker")
            .or_else(|| {
                let dev = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("python/telegram_worker.py");
                if dev.exists() { Some(dev) } else { None }
            })
            .ok_or_else(|| anyhow!("telegram-worker is missing"))?;

        let mut command = if worker.extension().and_then(|e|e.to_str()) == Some("py") {
            let mut c=Command::new("python3"); c.arg(&worker); c
        } else { Command::new(&worker) };
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = command.spawn().with_context(|| format!("failed to start {}", worker.display()))?;
        let stdin = child.stdin.take().ok_or_else(||anyhow!("telegram worker stdin missing"))?;
        let stdout = child.stdout.take().ok_or_else(||anyhow!("telegram worker stdout missing"))?;
        let stderr = child.stderr.take().ok_or_else(||anyhow!("telegram worker stderr missing"))?;

        let pending = self.pending.clone();
        let progress = self.progress.clone();
        tokio::spawn(async move {
            let mut lines=BufReader::new(stdout).lines();
            while let Ok(Some(line))=lines.next_line().await {
                let Ok(v)=serde_json::from_str::<Value>(&line) else { continue; };
                if v.get("event").and_then(Value::as_str)==Some("progress") {
                    if let Some(id)=v.get("request_id").and_then(Value::as_u64) {
                        if let Some(tx)=progress.lock().await.get(&id) { let _=tx.send(v); }
                    }
                    continue;
                }
                if v.get("event").is_some() { continue; }
                if let Some(id)=v.get("id").and_then(Value::as_u64) {
                    if let Some(tx)=pending.lock().await.remove(&id) {
                        let result=if v.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                            Ok(v.get("result").cloned().unwrap_or(Value::Null))
                        } else { Err(v.get("error").and_then(Value::as_str).unwrap_or("Telegram worker error").to_string()) };
                        let _=tx.send(result);
                    }
                    progress.lock().await.remove(&id);
                }
            }
            let mut map=pending.lock().await;
            for (_,tx) in map.drain() { let _=tx.send(Err("Telegram worker stopped unexpectedly".into())); }
            progress.lock().await.clear();
        });

        let errbuf=self.last_stderr.clone();
        tokio::spawn(async move {
            let mut lines=BufReader::new(stderr).lines();
            while let Ok(Some(line))=lines.next_line().await {
                let mut b=errbuf.lock(); b.push(line); if b.len()>50 { b.remove(0); }
            }
        });
        *guard = Some(ProcessState { child, stdin });
        Ok(())
    }

    pub async fn rpc(&self, method:&str, params:Value) -> Result<Value> {
        self.rpc_inner(method, params, None, None).await
    }

    pub async fn rpc_with_progress(
        &self,
        method:&str,
        params:Value,
        progress_tx:Option<mpsc::UnboundedSender<Value>>,
    ) -> Result<Value> {
        self.rpc_inner(method, params, progress_tx, None).await
    }

    pub async fn rpc_with_progress_cancellable(
        &self,
        method:&str,
        params:Value,
        progress_tx:Option<mpsc::UnboundedSender<Value>>,
        cancel:CancellationToken,
    ) -> Result<Value> {
        self.rpc_inner(method, params, progress_tx, Some(cancel)).await
    }

    async fn rpc_inner(
        &self,
        method:&str,
        params:Value,
        progress_tx:Option<mpsc::UnboundedSender<Value>>,
        cancel:Option<CancellationToken>,
    ) -> Result<Value> {
        self.ensure_process().await?;
        let id=self.seq.fetch_add(1,Ordering::Relaxed);
        let (tx,rx)=oneshot::channel();
        self.pending.lock().await.insert(id,tx);
        if let Some(p)=progress_tx { self.progress.lock().await.insert(id,p); }
        if let Err(e)=self.write_line(id,method,params).await {
            self.pending.lock().await.remove(&id);
            self.progress.lock().await.remove(&id);
            return Err(e);
        }

        let wait=async {
            let timeout_secs = if method == "download_media" { 60*60 } else if matches!(method, "catalog_page" | "search_page" | "list_media") { 35 } else { 120 };
            let result=match tokio::time::timeout(Duration::from_secs(timeout_secs),rx).await {
                Ok(response) => response.map_err(|_|anyhow!("Telegram worker response channel closed"))?,
                Err(_) => {
                    let cancel_id=self.seq.fetch_add(1,Ordering::Relaxed);
                    let _=self.write_line(cancel_id,"cancel_request",json!({"request_id":id})).await;
                    return Err(anyhow!("Telegram operation timed out"));
                }
            };
            result.map_err(|e|anyhow!(e))
        };
        tokio::pin!(wait);
        let result=if let Some(cancel)=cancel {
            tokio::select! {
                _=cancel.cancelled()=>{
                    self.pending.lock().await.remove(&id);
                    self.progress.lock().await.remove(&id);
                    let cancel_id=self.seq.fetch_add(1,Ordering::Relaxed);
                    let _=self.write_line(cancel_id,"cancel_request",json!({"request_id":id})).await;
                    return Err(anyhow!("cancelled"));
                }
                v=&mut wait=>v,
            }
        } else {
            wait.await
        };
        if result.is_err() {
            self.pending.lock().await.remove(&id);
            self.progress.lock().await.remove(&id);
        }
        result
    }

    async fn write_line(&self,id:u64,method:&str,params:Value)->Result<()> {
        self.ensure_process().await?;
        let line=serde_json::to_vec(&json!({"id":id,"method":method,"params":params}))?;
        let mut guard=self.process.lock().await;
        let proc=guard.as_mut().ok_or_else(||anyhow!("Telegram worker unavailable"))?;
        proc.stdin.write_all(&line).await?;
        proc.stdin.write_all(b"\n").await?;
        proc.stdin.flush().await?;
        Ok(())
    }

    pub fn stderr_tail(&self)->Vec<String>{self.last_stderr.lock().clone()}
}
