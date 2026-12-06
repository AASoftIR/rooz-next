use crate::{
    models::{NewJob, TelegramAutomation},
    queue,
    state::AppState,
    system,
};
use crate::clock::unix_timestamp;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::{collections::{HashMap}, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

pub fn spawn(state: AppState, app: AppHandle) {
    let pending_final: Arc<Mutex<HashMap<String, (String, String)>>> = Arc::new(Mutex::new(HashMap::new()));
    let pf = pending_final.clone();
    let media_state=state.clone(); let media_app=app.clone();
    tauri::async_runtime::spawn(async move { loop {
        if let Err(e)=tick_telegram_media(&media_state,&media_app).await { let _=media_app.emit("automation-error",e.to_string()); }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }});
    let reply_state=state.clone(); let reply_app=app.clone();
    tauri::async_runtime::spawn(async move { loop {
        if let Err(e)=tick_telegram_replies(&reply_state,&reply_app).await { let _=reply_app.emit("automation-error",e.to_string()); }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }});
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(e) = tick_schedules(&state, &app, &pf).await {
                let _ = app.emit("automation-error", e.to_string());
            }
            check_final_actions(&state, &pf);
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
}

async fn tick_telegram_media(state: &AppState, app: &AppHandle) -> anyhow::Result<()> {
    let now = unix_timestamp();
    let rules = state.db.automations()?;
    for rule in rules.into_iter().filter(|r| r.enabled && now - r.last_run_at >= r.interval_seconds.max(10)) {
        let Some(account) = state.db.account(&rule.account_id)? else { continue };
        let settings = state.settings.read().clone();
        let params = json!({
            "account":account.clone(),
            "peer_id":rule.peer_id,
            "min_id":rule.last_message_id,
            "limit":200,
            "media_types":rule.media_types.clone(),
            "caption_regex":rule.caption_regex.clone(),
            "proxy_url":if settings.proxy_enabled { settings.proxy_url.clone() } else { String::new() }
        });
        match state.telegram.rpc("scan_media", params).await {
            Ok(result) => {
                let max_id = result.get("max_id").and_then(Value::as_i64).unwrap_or(rule.last_message_id);
                if let Some(items) = result.get("items").and_then(Value::as_array) {
                    let batch = Uuid::new_v4().to_string();
                    for item in items {
                        let message_id = item.get("id").and_then(Value::as_i64).unwrap_or(0);
                        if message_id <= 0 { continue; }
                        let name = item.get("media_name").and_then(Value::as_str).unwrap_or("Telegram media");
                        let title = format!("{} · {}", rule.peer_title, name);
                        let source = queue::telegram_source_url(&rule.account_id, rule.peer_id, message_id, "message", -1);
                        if state.db.latest_job_for_url(&source)?.is_some() { continue; }
                        let new = NewJob {
                            kind: "telegram".into(),
                            title,
                            source_url: source,
                            output_path: rule.output_dir.clone(),
                            list_id: rule.list_id.clone(),
                            batch_id: Some(batch.clone()),
                            priority: Some(0),
                            metadata: queue::make_telegram_metadata(&rule.account_id, rule.peer_id, message_id),
                        };
                        let job = state.db.insert_job_with_status(&new, if rule.auto_start {"queued"} else {"paused"})?;
                        if rule.auto_start { let _ = state.queue_tx.send(job.id.clone()); }
                        let _ = app.emit("job-added", job);
                    }
                }
                state.db.set_automation_cursor(&rule.id, max_id, now)?;
            }
            Err(err) => {
                let _ = app.emit("automation-error", format!("{}: {}", rule.name, err));
                state.db.set_automation_cursor(&rule.id, rule.last_message_id, now)?;
            }
        }
    }
    Ok(())
}

async fn tick_telegram_replies(state: &AppState, app: &AppHandle) -> anyhow::Result<()> {
    let now = unix_timestamp();
    for rule in state.db.reply_rules()?.into_iter().filter(|r| {
        r.enabled && now - r.last_run_at >= r.interval_seconds.max(5).max(r.cooldown_seconds.min(3600))
    }) {
        let Some(account) = state.db.account(&rule.account_id)? else { continue };
        let settings = state.settings.read().clone();
        let proxy_url = if settings.proxy_enabled { settings.proxy_url.clone() } else { String::new() };
        let params = json!({
            "account":account.clone(),
            "peer_id":rule.peer_id,
            "only_private":rule.only_private,
            "match_mode":rule.match_mode.clone(),
            "pattern":rule.pattern.clone(),
            "cursor":rule.cursor.clone(),
            "created_at":rule.created_at,
            "max_chats":120,
            "max_results":50,
            "proxy_url":proxy_url.clone(),
        });
        match state.telegram.rpc("scan_reply_rule", params).await {
            Ok(result) => {
                let mut cursor = result.get("cursor").cloned().unwrap_or_else(|| rule.cursor.clone());
                if !cursor.is_object() { cursor = json!({}); }
                if let Some(errors) = result.get("errors").and_then(Value::as_array) {
                    if !errors.is_empty() { let _ = app.emit("automation-error", format!("{}: {}", rule.name, errors.iter().filter_map(Value::as_str).take(3).collect::<Vec<_>>().join("; "))); }
                }
                if result.get("dropped_updates").and_then(Value::as_u64).unwrap_or(0)>0 {
                    let _=app.emit("automation-error",format!("{}: bot inbox reached its retention limit; older updates may be unavailable",rule.name));
                }
                if let Some(items) = result.get("items").and_then(Value::as_array) {
                    for item in items {
                        let peer_id = item.get("peer_id").and_then(Value::as_i64).unwrap_or(0);
                        let message_id = item.get("id").and_then(Value::as_i64).unwrap_or(0);
                        if peer_id == 0 || message_id == 0 { continue; }
                        let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                        let sender = item.get("sender_name").and_then(Value::as_str).unwrap_or("");
                        let chat = item.get("peer_title").and_then(Value::as_str).unwrap_or("");
                        let response = render_reply_template(&rule.response_text, text, sender, chat);
                        if !response.trim().is_empty() {
                            let send_params = json!({
                                "account":account.clone(),
                                "peer_id":peer_id,
                                "text":response,
                                "rule_id":rule.id.clone(),
                                "reply_to":message_id,
                                "proxy_url":proxy_url.clone(),
                            });
                            if let Err(e) = state.telegram.rpc("send_rule_reply", send_params).await {
                                let _ = app.emit("automation-error", format!("{} → {}: {}", rule.name, chat, e));
                                continue;
                            }
                        }
                        let source = queue::telegram_source_url(&rule.account_id, peer_id, message_id, "message", -1);
                        if rule.download_media && item.get("media_type").and_then(Value::as_str).is_some() && state.db.latest_job_for_url(&source)?.is_none() {
                            let title = format!("{} · {}", chat, item.get("media_name").and_then(Value::as_str).unwrap_or("Telegram media"));
                            let job = state.db.insert_job(&NewJob {
                                kind:"telegram".into(), title,
                                source_url:source,
                                output_path:settings.download_dir.clone(), list_id:None, batch_id:None, priority:Some(0),
                                metadata:queue::make_telegram_metadata(&rule.account_id,peer_id,message_id),
                            })?;
                            if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
                            let _ = app.emit("job-added", job);
                        }
                        cursor[peer_id.to_string().as_str()] = json!(message_id);
                        state.db.set_reply_rule_state(&rule.id, &cursor, now)?;
                        let _ = app.emit("telegram-auto-reply", json!({"rule":rule.name.clone(),"peer_id":peer_id,"peer_title":chat,"message_id":message_id}));
                    }
                }
                state.db.set_reply_rule_state(&rule.id, &cursor, now)?;
            }
            Err(e) => {
                let _ = app.emit("automation-error", format!("Auto reply {}: {}", rule.name, e));
                state.db.set_reply_rule_state(&rule.id, &rule.cursor, now)?;
            }
        }
    }
    Ok(())
}

fn render_reply_template(template: &str, message: &str, sender: &str, chat: &str) -> String {
    // Single pass: message text must not be interpreted as another template.
    let mut output=String::new();
    let mut rest=template;
    while let Some(pos)=rest.find('{') {
        output.push_str(&rest[..pos]);
        rest=&rest[pos..];
        if let Some(tail)=rest.strip_prefix("{message}") {output.push_str(message);rest=tail;}
        else if let Some(tail)=rest.strip_prefix("{sender}") {output.push_str(sender);rest=tail;}
        else if let Some(tail)=rest.strip_prefix("{chat}") {output.push_str(chat);rest=tail;}
        else {output.push('{');rest=&rest[1..];}
    }
    output.push_str(rest);
    output.chars().take(4096).collect()
}

async fn tick_schedules(state: &AppState, app: &AppHandle, pending: &Arc<Mutex<HashMap<String, (String, String)>>>) -> anyhow::Result<()> {
    let now = unix_timestamp();
    for schedule in state.db.schedules()?.into_iter().filter(|s| s.enabled && s.run_at <= now && s.last_run_at < s.run_at) {
        let jobs = state.db.list_jobs_for_list(&schedule.list_id)?;
        for job in jobs {
            if matches!(job.status.as_str(), "queued" | "paused" | "failed" | "cancelled") {
                let _ = queue::resume(state, &job.id);
            }
        }
        if schedule.final_action != "none" {
            pending.lock().insert(schedule.id.clone(), (schedule.list_id.clone(), schedule.final_action.clone()));
        }
        let next = match schedule.repeat_mode.as_str() {
            "daily" => Some(schedule.run_at + 86_400),
            "weekly" => Some(schedule.run_at + 7 * 86_400),
            _ => None,
        };
        state.db.mark_schedule_run(&schedule.id, now, next)?;
        let _ = app.emit("schedule-fired", json!({"id":schedule.id,"name":schedule.name}));
    }
    Ok(())
}

fn check_final_actions(state: &AppState, pending: &Arc<Mutex<HashMap<String, (String, String)>>>) {
    let snapshot = pending.lock().clone();
    let mut done = Vec::new();
    for (schedule_id, (list_id, action)) in snapshot {
        let Ok(jobs) = state.db.list_jobs_for_list(&list_id) else { continue };
        if jobs.is_empty() { continue; }
        let active = jobs.iter().any(|j| matches!(j.status.as_str(), "queued" | "starting" | "downloading" | "paused"));
        if !active {
            let _ = system::final_action(&action);
            done.push(schedule_id);
        }
    }
    let mut map = pending.lock();
    for id in done { map.remove(&id); }
}

pub fn new_rule(mut rule: TelegramAutomation) -> TelegramAutomation {
    if rule.id.is_empty() { rule.id = Uuid::new_v4().to_string(); }
    if rule.created_at == 0 { rule.created_at = unix_timestamp(); }
    rule
}
