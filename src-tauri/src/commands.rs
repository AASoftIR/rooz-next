use crate::{automation, db::Db, engine, media, models::*, proxy_core, queue, social, state::AppState, system, tools, web_lab, youtube};
use crate::clock::unix_timestamp;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, process::Command, sync::atomic::Ordering};
use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;
use uuid::Uuid;

fn err<E: std::fmt::Display>(e: E) -> String { e.to_string() }

#[tauri::command]
pub fn get_dashboard(state: State<'_, AppState>) -> Result<DashboardStats, String> {
    state.db.dashboard().map_err(err)
}

#[tauri::command]
pub fn list_jobs(
    state: State<'_, AppState>,
    status: Option<String>,
    list_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Job>, String> {
    state.db.list_jobs(
        status.as_deref(), list_id.as_deref(),
        limit.unwrap_or(200).clamp(1, 1000), offset.unwrap_or(0).max(0)
    ).map_err(err)
}

#[tauri::command]
pub fn list_library(
    state: State<'_, AppState>, query: Option<String>, limit: Option<i64>, offset: Option<i64>
) -> Result<Vec<LibraryItem>, String> {
    state.db.library(query.as_deref(), limit.unwrap_or(100).clamp(1,500), offset.unwrap_or(0).max(0)).map_err(err)
}

#[tauri::command]
pub fn list_download_lists(state: State<'_, AppState>) -> Result<Vec<DownloadList>, String> {
    state.db.lists().map_err(err)
}

#[tauri::command]
pub fn create_download_list(state: State<'_, AppState>, name: String, color: Option<String>) -> Result<DownloadList, String> {
    if name.trim().is_empty() { return Err("List name cannot be empty".into()); }
    state.db.add_list(&name, color.as_deref().unwrap_or("#7c5cff")).map_err(err)
}

#[tauri::command]
pub fn enqueue_url(app: AppHandle, state: State<'_, AppState>, request: EnqueueRequest) -> Result<Job, String> {
    let url = request.url.trim();
    let parsed = Url::parse(url).map_err(err)?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err("Only HTTP(S) URLs are accepted here".into()); }
    if url.contains("t.me/") || url.contains("telegram.me/") {
        return Err("Telegram links need an authenticated account. Use Telegram → Downloads.".into());
    }
    let kind = if is_youtube(url) { "youtube" } else if social::platform(url).is_some() { "media" } else { "http" };
    let settings = state.settings.read().clone();
    if matches!(settings.duplicate_policy.as_str(), "skip" | "reuse") {
        if let Some(existing) = state.db.latest_job_for_url(url).map_err(err)? {
            if settings.duplicate_policy == "reuse" || existing.status == "completed" { return Ok(existing); }
        }
    }
    let title = request.title.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| guess_name(url));
    let output = request.output_dir.unwrap_or_else(|| smart_output_dir(&settings, &title, url));
    let metadata = if kind == "media" {
        json!({"generic_media":true,"format":"bestvideo*+bestaudio/best","output_is_dir":true,"social_platform":social::platform(url)})
    } else if kind == "youtube" {
        youtube::metadata("bestvideo*+bestaudio/best", false, "mp3", false, false, None)
    } else {
        json!({
            "headers":request.headers.unwrap_or(Value::Null),
            "checksum_sha256":request.checksum_sha256.unwrap_or_default(),
            "mirrors":request.mirrors.unwrap_or_default(),
            "smart_category":settings.smart_categories_enabled,
            "output_is_dir":true
        })
    };
    let job = state.db.insert_job(&NewJob {
        kind: kind.into(), title, source_url: url.into(), output_path: output,
        list_id: request.list_id, batch_id: None, priority: Some(0), metadata
    }).map_err(err)?;
    if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
    let _ = app.emit("job-added", job.clone());
    Ok(job)
}

#[tauri::command]
pub fn enqueue_batch(
    app: AppHandle, state: State<'_, AppState>, urls: Vec<String>, output_dir: Option<String>, list_id: Option<String>
) -> Result<Vec<Job>, String> {
    let batch = Uuid::new_v4().to_string();
    let settings = state.settings.read().clone();
    let mut out = Vec::new();
    for raw in urls.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let Ok(parsed) = Url::parse(&raw) else { continue };
        if !matches!(parsed.scheme(), "http" | "https") || raw.contains("t.me/") { continue; }
        if settings.duplicate_policy != "allow" {
            if let Ok(Some(existing)) = state.db.latest_job_for_url(&raw) {
                if settings.duplicate_policy == "reuse" || (settings.duplicate_policy == "skip" && existing.status == "completed") { out.push(existing); continue; }
            }
        }
        let kind = if is_youtube(&raw) { "youtube" } else if social::platform(&raw).is_some() { "media" } else { "http" };
        let title = guess_name(&raw);
        let output = output_dir.clone().unwrap_or_else(|| smart_output_dir(&settings, &title, &raw));
        let metadata = if kind == "media" {
            json!({"generic_media":true,"format":"bestvideo*+bestaudio/best","output_is_dir":true,"social_platform":social::platform(&raw)})
        } else if kind == "youtube" {
            youtube::metadata("bestvideo*+bestaudio/best", false, "mp3", false, false, None)
        } else { json!({"smart_category":settings.smart_categories_enabled,"output_is_dir":true}) };
        let job = state.db.insert_job(&NewJob {
            kind: kind.into(), title, source_url: raw, output_path: output,
            list_id: list_id.clone(), batch_id: Some(batch.clone()), priority: Some(0), metadata
        }).map_err(err)?;
        if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
        let _ = app.emit("job-added", job.clone());
        out.push(job);
    }
    Ok(out)
}

#[tauri::command]
pub fn pause_job(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    queue::pause(&state, &id).map_err(err)?; emit_job(&app, &state.db, &id); Ok(())
}
#[tauri::command]
pub fn resume_job(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    queue::resume(&state, &id).map_err(err)?; emit_job(&app, &state.db, &id); Ok(())
}
#[tauri::command]
pub fn cancel_job(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    queue::cancel(&state, &id).map_err(err)?; emit_job(&app, &state.db, &id); Ok(())
}
#[tauri::command]
pub fn retry_job(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    queue::retry(&state, &id).map_err(err)?; emit_job(&app, &state.db, &id); Ok(())
}
#[tauri::command]
pub fn remove_job(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if let Some(t) = state.controls.lock().get(&id) { t.cancel(); }
    state.db.delete_job(&id).map_err(err)
}

#[tauri::command]
pub fn batch_job_action(app: AppHandle, state: State<'_, AppState>, ids: Vec<String>, action: String) -> Result<(), String> {
    for id in ids {
        match action.as_str() {
            "pause" => queue::pause(&state, &id),
            "resume" => queue::resume(&state, &id),
            "retry" => queue::retry(&state, &id),
            "cancel" => queue::cancel(&state, &id),
            "remove" => state.db.delete_job(&id),
            _ => return Err("Unknown batch action".into()),
        }.map_err(err)?;
        emit_job(&app, &state.db, &id);
    }
    Ok(())
}

#[tauri::command]
pub fn set_jobs_priority(app: AppHandle, state: State<'_, AppState>, ids: Vec<String>, priority: i64) -> Result<usize, String> {
    if !(-1..=2).contains(&priority) { return Err("Priority must be Low (-1), Normal (0), High (1) or Urgent (2)".into()); }
    if ids.len()>1000 { return Err("Choose at most 1000 jobs at once".into()); }
    let mut changed=0usize;
    for id in ids {
        if state.db.set_job_priority(&id,priority).is_ok() {
            changed+=1;
            emit_job(&app,&state.db,&id);
        }
    }
    let _=state.queue_tx.send(String::new());
    Ok(changed)
}

fn safe_csv_cell(value: &str) -> String {
    // CSV quoting alone does not prevent spreadsheet formula execution.
    let dangerous=value.trim_start().chars().next().is_some_and(|c|matches!(c,'='|'+'|'-'|'@'|'\t'|'\r'));
    let safe=if dangerous {format!("'{value}")} else {value.to_string()};
    format!("\"{}\"",safe.replace('"',"\"\""))
}

fn report_failure_kind(error: Option<&str>) -> &'static str {
    let Some(error)=error else {return "none"};
    let lower=error.to_ascii_lowercase();
    if lower.contains("429") || lower.contains("rate limit") {"rate-limited"}
    else if lower.contains("401") || lower.contains("403") || lower.contains("cookies") {"authentication"}
    else if lower.contains("timed out") || lower.contains("connection") || lower.contains("stalled") {"network"}
    else {"other"}
}

#[tauri::command]
pub fn export_job_report(state: State<'_, AppState>, path: String, format: String) -> Result<usize, String> {
    if !matches!(format.as_str(),"csv"|"json") {return Err("Only CSV or JSON exports are supported".into());}
    let target=Path::new(&path);
    if target.extension().and_then(|s|s.to_str()).map(str::to_ascii_lowercase).as_deref()!=Some(format.as_str()) {
        return Err(format!("Choose a .{format} output file"));
    }
    let jobs=state.db.list_jobs(None,None,50_000,0).map_err(err)?;
    let records:Vec<&Job>=jobs.iter().filter(|j|matches!(j.status.as_str(),"completed"|"failed"|"cancelled")).collect();
    let host=|j:&Job|Url::parse(&j.source_url).ok().and_then(|u|u.host_str().map(str::to_owned)).unwrap_or_else(||j.kind.clone());
    let output=if format=="json" {
        let rows:Vec<Value>=records.iter().map(|j|json!({
            "kind":j.kind,"status":j.status,"title":j.title,"host":host(j),
            "downloaded_bytes":j.downloaded_bytes,"total_bytes":j.total_bytes,"priority":j.priority,
            "created_at":j.created_at,"completed_at":j.completed_at,"failure_category":report_failure_kind(j.error.as_deref())
        })).collect();
        serde_json::to_string_pretty(&rows).map_err(err)?
    } else {
        let mut lines=vec!["kind,status,title,host,downloaded_bytes,total_bytes,priority,created_at,completed_at,failure_category".to_string()];
        for j in &records {
            lines.push([
                safe_csv_cell(&j.kind),safe_csv_cell(&j.status),safe_csv_cell(&j.title),safe_csv_cell(&host(j)),
                j.downloaded_bytes.to_string(),j.total_bytes.to_string(),j.priority.to_string(),j.created_at.to_string(),
                j.completed_at.map(|t|t.to_string()).unwrap_or_default(),safe_csv_cell(report_failure_kind(j.error.as_deref())),
            ].join(","));
        }
        lines.join("\n")+"\n"
    };
    std::fs::write(target,output).map_err(err)?;
    Ok(records.len())
}

#[cfg(test)]
mod report_tests {
    use super::{report_failure_kind,safe_csv_cell};
    #[test] fn csv_never_executes_formulas() {
        assert_eq!(safe_csv_cell("=2+2"),"\"'=2+2\"");
        assert_eq!(safe_csv_cell("safe, quoted"),"\"safe, quoted\"");
        assert_eq!(safe_csv_cell("a\"b"),"\"a\"\"b\"");
    }
    #[test] fn failure_report_hides_raw_error() {
        assert_eq!(report_failure_kind(Some("HTTP 429 private_token=secret")),"rate-limited");
        assert_eq!(report_failure_kind(None),"none");
    }
}

#[tauri::command]
pub async fn diagnose_url(state: State<'_, AppState>, url: String) -> Result<Value, String> {
    let settings = state.settings.read().clone();
    engine::http::diagnose(&settings, url.trim()).await.map_err(err)
}

#[tauri::command]
pub async fn benchmark_http(state: State<'_, AppState>, url: String) -> Result<Value, String> {
    let settings = state.settings.read().clone();
    engine::http::benchmark(&settings, url.trim()).await.map_err(err)
}

#[tauri::command]
pub async fn youtube_inspect(state: State<'_, AppState>, app: AppHandle, url: String) -> Result<YouTubeInspectResult, String> {
    let settings = state.settings.read().clone();
    youtube::inspect(&app, url.trim(), &settings).await.map_err(err)
}

fn enqueue_youtube_inner(app: &AppHandle, state: &AppState, request: YoutubeEnqueueRequest, batch_id: Option<String>) -> Result<Job, String> {
    let settings = state.settings.read().clone();
    let output = request.output_dir.unwrap_or(settings.download_dir.clone());
    let audio_format = request.audio_format.as_deref().unwrap_or("mp3");
    let mut meta = youtube::metadata(
        &request.format, request.audio_only, audio_format,
        request.subtitles, request.sponsorblock, request.cookie_source.as_deref()
    );
    let langs = request.subtitle_languages.as_deref().unwrap_or("en.*,fa.*,fr.*");
    if langs.len() > 100 || !langs.chars().all(|c| c.is_ascii_alphanumeric() || ",.*_-".contains(c)) {
        return Err("Invalid subtitle language selector".into());
    }
    let subtitle_format = request.subtitle_format.as_deref().unwrap_or("best");
    let container = request.merge_container.as_deref().unwrap_or("mkv");
    if !matches!(subtitle_format, "best" | "srt" | "vtt" | "ass") || !matches!(container, "mkv" | "mp4" | "webm") { return Err("Invalid output format".into()); }
    let clip = match (request.clip_start, request.clip_end) {
        (None, None) => None,
        (Some(start), Some(end)) if end > start && end <= 86400 && !request.split_chapters && !request.download_archive => Some(format!("*{start}-{end}")),
        _ => return Err("Clip requires start/end seconds (0–86400), end > start, archive and chapter splitting disabled".into()),
    };
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("write_thumbnail".into(), Value::Bool(request.write_thumbnail));
        obj.insert("write_info_json".into(), Value::Bool(request.write_info_json));
        obj.insert("subtitle_format".into(), Value::String(subtitle_format.to_owned()));
        obj.insert("merge_container".into(), Value::String(container.to_owned()));
        if let Some(clip) = clip { obj.insert("clip_section".into(), Value::String(clip)); }
        obj.insert("download_archive".into(), Value::Bool(request.download_archive));
        obj.insert("split_chapters".into(), Value::Bool(request.split_chapters));
        obj.insert("write_description".into(), Value::Bool(request.write_description));
        obj.insert("subtitle_languages".into(), Value::String(langs.to_owned()));
    }
    let job = state.db.insert_job(&NewJob {
        kind: "youtube".into(), title: request.title, source_url: request.url, output_path: output,
        list_id: request.list_id, batch_id, priority: Some(0), metadata: meta
    }).map_err(err)?;
    if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
    let _ = app.emit("job-added", job.clone());
    Ok(job)
}

#[tauri::command]
pub fn enqueue_youtube(app: AppHandle, state: State<'_, AppState>, request: YoutubeEnqueueRequest) -> Result<Job, String> {
    enqueue_youtube_inner(&app, &state, request, None)
}

#[tauri::command]
pub fn enqueue_youtube_batch(app: AppHandle, state: State<'_, AppState>, requests: Vec<YoutubeEnqueueRequest>) -> Result<Vec<Job>, String> {
    if requests.is_empty() { return Ok(Vec::new()); }
    let batch = Uuid::new_v4().to_string();
    requests.into_iter().map(|r| enqueue_youtube_inner(&app, &state, r, Some(batch.clone()))).collect()
}

#[tauri::command]
pub fn youtube_cookie_candidates() -> Vec<String> { youtube::detected_browsers() }

#[tauri::command]
pub async fn social_inspect(state: State<'_, AppState>, app: AppHandle, url: String) -> Result<Value, String> {
    let settings = state.settings.read().clone();
    social::inspect(&app, url.trim(), &settings).await.map_err(err)
}

#[tauri::command]
pub fn enqueue_social(app: AppHandle, state: State<'_, AppState>, request: SocialEnqueueRequest) -> Result<Job, String> {
    let platform = social::platform(&request.url).ok_or_else(|| "Only Instagram posts/reels and X/Twitter statuses are supported here".to_string())?;
    let settings = state.settings.read().clone();
    if settings.duplicate_policy != "allow" {
        if let Some(old) = state.db.latest_job_for_url(&request.url).map_err(err)? {
            if settings.duplicate_policy == "reuse" || (settings.duplicate_policy == "skip" && old.status == "completed") { return Ok(old); }
        }
    }
    let title = if request.title.trim().is_empty() { guess_name(&request.url) } else { request.title.trim().to_string() };
    let job = state.db.insert_job(&NewJob {
        kind:"media".into(), title, source_url:request.url,
        output_path:request.output_dir.unwrap_or_else(||settings.download_dir.clone()),
        list_id:request.list_id, batch_id:None, priority:Some(0),
        metadata:json!({"generic_media":true,"social_platform":platform,"format":"bestvideo*+bestaudio/best",
            "audio_only":request.audio_only,"audio_format":"mp3","cookie_source":request.cookie_source,"output_is_dir":true})
    }).map_err(err)?;
    if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
    let _ = app.emit("job-added", job.clone());
    Ok(job)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppSettings { state.settings.read().clone() }

#[tauri::command]
pub async fn proxy_core_start(state: State<'_, AppState>, app: AppHandle, config: String, route_downloads: bool) -> Result<Value, String> {
    proxy_core::start(&state, &app, &config, route_downloads).await.map_err(err)
}

#[tauri::command]
pub async fn proxy_core_stop(state: State<'_, AppState>) -> Result<Value, String> { proxy_core::stop(&state).await.map_err(err) }

#[tauri::command]
pub fn proxy_core_status(state: State<'_, AppState>) -> Result<Value, String> { proxy_core::status(&state).map_err(err) }

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, mut settings: AppSettings) -> Result<(), String> {
    if !(1..=32).contains(&settings.http_chunk_mib) { return Err("HTTP chunk size must be between 1 and 32 MiB".into()); }
    if settings.http_connections == 0 || settings.http_connections > 32 { return Err("HTTP connections must be between 1 and 32".into()); }
    if settings.max_active_jobs == 0 || settings.max_active_jobs > 16 { return Err("Active jobs must be between 1 and 16".into()); }
    if settings.max_jobs_per_host == 0 || settings.max_jobs_per_host > 8 { return Err("Per-host jobs must be between 1 and 8".into()); }
    if settings.youtube_concurrent_fragments == 0 || settings.youtube_concurrent_fragments > 32 { return Err("YouTube concurrent fragments must be between 1 and 32".into()); }
    if settings.youtube_inspect_limit < 20 || settings.youtube_inspect_limit > 1000 { return Err("YouTube inspect limit must be between 20 and 1000".into()); }
    if settings.telegram_default_interval < 10 { return Err("Telegram watcher interval must be at least 10 seconds".into()); }
    if settings.web_lab_timeout_seconds < 8 || settings.web_lab_timeout_seconds > 120 { return Err("Smart Browser timeout must be between 8 and 120 seconds".into()); }
    if !matches!(settings.bandwidth_mode.as_str(), "quiet" | "balanced" | "turbo" | "custom") { return Err("Invalid bandwidth mode".into()); }
    if !matches!(settings.duplicate_policy.as_str(), "allow" | "ask" | "skip" | "reuse") { return Err("Invalid duplicate policy".into()); }
    if settings.proxy_enabled {
        let proxy = Url::parse(settings.proxy_url.trim()).map_err(|_| "Invalid explicit proxy URL".to_string())?;
        if !matches!(proxy.scheme(), "http" | "https" | "socks5" | "socks5h" | "socks4") || proxy.host_str().is_none() || proxy.port_or_known_default().is_none() { return Err("Explicit proxy requires a supported scheme, host and port".into()); }
    }
    if settings.bridge_port == 0 { return Err("Browser bridge port must be between 1 and 65535".into()); }
    if settings.download_dir.trim().is_empty() { return Err("Download folder cannot be empty".into()); }
    if !matches!(settings.youtube_cookie_mode.as_str(), "auto" | "browser" | "file" | "none") { return Err("Invalid YouTube cookie mode".into()); }
    std::fs::create_dir_all(&settings.download_dir).map_err(err)?;
    let mut current = state.settings.write();
    settings.bridge_token = current.bridge_token.clone();
    state.db.save_app_settings(&settings).map_err(err)?;
    *current = settings;
    Ok(())
}

#[tauri::command]
pub fn tool_status(app: AppHandle) -> Vec<ToolStatus> {
    vec![
        tools::tool_status(&app, "yt-dlp", true),
        tools::tool_status(&app, "telegram-worker", true),
        tools::tool_status(&app, "web-lab-worker", true),
        tools::tool_status(&app, "ffmpeg", false),
        tools::tool_status(&app, "ffprobe", false),
        tools::tool_status(&app, "deno", true),
        tools::tool_status(&app, "aria2c", false),
        tools::tool_status(&app, "rtcwake", false),
    ]
}

#[tauri::command]
pub fn media_presets() -> Value { media::presets() }

#[tauri::command]
pub async fn run_media_tool(request: MediaToolRequest) -> Result<String, String> { media::run(request).await.map_err(err) }

#[tauri::command]
pub async fn media_probe(input: String) -> Result<Value, String> { media::probe(&input).await.map_err(err) }

#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let status = Command::new("xdg-open").arg(&path).status().map_err(err)?;
    if status.success() { Ok(()) } else { Err("xdg-open failed".into()) }
}

#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(path);
    let dir = if p.is_dir() { p } else { p.parent().unwrap_or(Path::new(".")).to_path_buf() };
    let status = Command::new("xdg-open").arg(dir).status().map_err(err)?;
    if status.success() { Ok(()) } else { Err("xdg-open failed".into()) }
}

#[tauri::command]
pub fn browser_pairing(state: State<'_, AppState>) -> Value {
    let s = state.settings.read();
    let last_seen = state.browser_last_seen.load(Ordering::Relaxed);
    let age = if last_seen > 0 { (unix_timestamp() - last_seen).max(0) } else { i64::MAX };
    json!({
        "port":s.bridge_port,
        "token":s.bridge_token,
        "url":format!("http://127.0.0.1:{}",s.bridge_port),
        "extension_last_seen": if last_seen > 0 { Value::from(last_seen) } else { Value::Null },
        "extension_online": age <= 90,
        "bridge_listening": state.bridge_listening.load(Ordering::Relaxed),
        "pairing_until": state.pairing_until.load(Ordering::Acquire)
    })
}

#[tauri::command]
pub fn browser_allow_pairing(state: State<'_, AppState>) -> i64 {
    let deadline = unix_timestamp() + 60;
    state.pairing_until.store(deadline, Ordering::Release);
    deadline
}

#[tauri::command]
pub fn browser_revoke_pairing(state: State<'_, AppState>) -> Result<(), String> {
    state.pairing_until.store(0, Ordering::Release);
    let mut settings = state.settings.write();
    let mut updated = settings.clone();
    updated.bridge_token = format!("og2_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    state.db.save_app_settings(&updated).map_err(err)?;
    *settings = updated;
    state.browser_last_seen.store(0, Ordering::Relaxed);
    // Pending offers from old clients should not be accepted after revocation.
    state.pending_captures.lock().clear();
    Ok(())
}

#[tauri::command]
pub async fn verify_library_file(state: State<'_, AppState>, id: String, expected: Option<String>) -> Result<Value, String> {
    let job = state.db.get_job(&id).map_err(err)?.ok_or_else(|| "Download not found".to_string())?;
    if job.status != "completed" { return Err("Only completed downloads can be verified".into()); }
    let expected = expected.filter(|s| !s.trim().is_empty()).or_else(|| job.metadata.get("checksum_sha256").and_then(Value::as_str).map(str::to_owned));
    let path = PathBuf::from(job.output_path);
    tokio::task::spawn_blocking(move || crate::postprocess::inspect_checksum(&path, expected.as_deref()))
        .await.map_err(err)?.map_err(err)
}

#[tauri::command]
pub fn browser_pending_captures(state: State<'_, AppState>) -> Vec<BrowserCapture> {
    let mut items = state.pending_captures.lock().values().cloned().collect::<Vec<_>>();
    items.sort_by_key(|c| -c.created_at);
    items
}


#[tauri::command]
pub fn browser_get_capture(state: State<'_, AppState>, id: String) -> Option<BrowserCapture> {
    state.pending_captures.lock().get(&id).cloned()
}

#[tauri::command]
pub fn browser_resources(state: State<'_, AppState>, page_url: Option<String>, query: Option<String>, limit: Option<i64>) -> Result<Vec<BrowserResource>, String> {
    state.db.browser_resources(page_url.as_deref(), query.as_deref(), limit.unwrap_or(500).clamp(1,2000)).map_err(err)
}

#[tauri::command]
pub fn browser_clear_resources(state: State<'_, AppState>, page_url: Option<String>) -> Result<(), String> {
    state.db.clear_browser_resources(page_url.as_deref()).map_err(err)
}

#[tauri::command]
pub fn enqueue_browser_resources(app: AppHandle, state: State<'_, AppState>, items: Vec<BrowserResourceInput>, output_dir: Option<String>, list_id: Option<String>) -> Result<Vec<Job>, String> {
    let settings=state.settings.read().clone();
    let batch=Uuid::new_v4().to_string();
    let mut out=Vec::new();
    for item in items {
        let Ok(parsed) = Url::parse(&item.url) else { continue; };
        if !matches!(parsed.scheme(), "http" | "https") { continue; }
        let mut headers=serde_json::Map::new();
        if !item.referrer.is_empty(){headers.insert("referer".into(),Value::String(item.referrer.clone()));}
        if !item.cookies.is_empty(){headers.insert("cookie".into(),Value::String(item.cookies.clone()));}
        if !item.user_agent.is_empty(){headers.insert("user-agent".into(),Value::String(item.user_agent.clone()));}
        let title=if item.filename.trim().is_empty(){guess_name(&item.url)}else{item.filename.clone()};
        let output=output_dir.clone().unwrap_or_else(||smart_output_dir(&settings,&title,&item.url));
        // HLS/DASH manifests are not ordinary files: queue them through yt-dlp's
        // generic media pipeline so OmniGet downloads the segments and muxes the
        // final stream instead of saving a tiny .m3u8/.mpd text file. Captured
        // browser headers are forwarded because many CDNs require the same
        // referrer/cookies/user-agent that the page used.
        let youtube_page = youtube::is_youtube_page_url(&item.url);
        let is_stream = youtube_page || social::platform(&item.url).is_some() || item.kind == "manifest"
            || item.mime.to_ascii_lowercase().contains("mpegurl")
            || item.mime.to_ascii_lowercase().contains("dash+xml");
        let kind = if is_stream { "media" } else { "http" };
        let metadata = if is_stream {
            json!({
                "generic_media":!youtube_page,
                "http_headers":headers,
                "captured_by":"resource-radar",
                "mime":item.mime,
                "page_url":item.page_url,
                "source":item.source,
                "format":"bestvideo*+bestaudio/best",
                "output_is_dir":true
            })
        } else {
            json!({"headers":headers,"captured_by":"resource-radar","mime":item.mime,"page_url":item.page_url,"source":item.source,"requested_filename":title,"output_is_dir":true})
        };
        let job=state.db.insert_job(&NewJob{kind:kind.into(),title,source_url:item.url.clone(),output_path:output,list_id:list_id.clone(),batch_id:Some(batch.clone()),priority:Some(0),metadata}).map_err(err)?;
        if settings.auto_start_queue{let _=state.queue_tx.send(job.id.clone());}
        let _=app.emit("job-added",job.clone());out.push(job);
    }
    Ok(out)
}

#[tauri::command]
pub async fn web_analyze_page(app: AppHandle, state: State<'_, AppState>, request: PageAnalyzeRequest) -> Result<PageAnalyzeResult, String> {
    let settings=state.settings.read().clone();
    let result=web_lab::analyze(&app,request,&settings).await.map_err(err)?;
    let _=state.db.upsert_browser_resources(&result.resources);
    Ok(result)
}

#[tauri::command]
pub fn grabber_projects(state: State<'_, AppState>) -> Result<Vec<GrabberProject>, String> { state.db.grabber_projects().map_err(err) }

#[tauri::command]
pub fn save_grabber_project(state: State<'_, AppState>, mut project: GrabberProject) -> Result<GrabberProject, String> {
    if project.id.is_empty(){project.id=Uuid::new_v4().to_string();}
    if project.created_at==0{project.created_at=unix_timestamp();}
    state.db.upsert_grabber_project(&project).map_err(err)?;Ok(project)
}

#[tauri::command]
pub fn delete_grabber_project(state: State<'_, AppState>, id:String)->Result<(),String>{state.db.delete_grabber_project(&id).map_err(err)}

#[tauri::command]
pub fn browser_resolve_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    accept: bool,
    output_dir: Option<String>,
    list_id: Option<String>,
    start_immediately: Option<bool>,
    filename: Option<String>,
) -> Result<Option<Job>, String> {
    let capture = state.pending_captures.lock().get(&id).cloned().ok_or_else(|| "Capture request expired".to_string())?;
    if capture.status != "pending" { return Err("Capture request was already resolved".into()); }
    if !accept {
        if let Some(c) = state.pending_captures.lock().get_mut(&id) { c.status = "rejected".into(); }
        return Ok(None);
    }
    let settings = state.settings.read().clone();
    let chosen_filename = filename.filter(|v| !v.trim().is_empty()).unwrap_or_else(|| capture.filename.clone());
    let mut headers = serde_json::Map::new();
    if !capture.referrer.is_empty() { headers.insert("referer".into(), Value::String(capture.referrer.clone())); }
    if !capture.cookies.is_empty() { headers.insert("cookie".into(), Value::String(capture.cookies.clone())); }
    if !capture.user_agent.is_empty() { headers.insert("user-agent".into(), Value::String(capture.user_agent.clone())); }
    let lower_url = capture.url.to_ascii_lowercase();
    let lower_type = capture.content_type.to_ascii_lowercase();
    let youtube_page = youtube::is_youtube_page_url(&capture.url);
    let is_stream = youtube_page || social::platform(&capture.url).is_some() || lower_url.contains(".m3u8") || lower_url.contains(".mpd")
        || lower_type.contains("mpegurl") || lower_type.contains("dash+xml");
    let metadata = if is_stream {
        json!({"generic_media":!youtube_page,"http_headers":headers,"captured_by":"browser-extension","capture_id":id,"content_type":capture.content_type,"page_url":capture.page_url,"page_title":capture.page_title,"reported_size":capture.size,"format":"bestvideo*+bestaudio/best","output_is_dir":true})
    } else {
        json!({"headers":headers,"captured_by":"browser-extension","capture_id":id,"content_type":capture.content_type,"page_url":capture.page_url,"page_title":capture.page_title,"reported_size":capture.size,"requested_filename":chosen_filename,"output_is_dir":true})
    };
    let job = state.db.insert_job(&NewJob {
        kind: if is_stream { "media".into() } else { "http".into() }, title: chosen_filename.clone(), source_url: capture.url.clone(),
        output_path: output_dir.unwrap_or_else(||smart_output_dir(&settings,&chosen_filename,&capture.url)), list_id, batch_id: None, priority: Some(0), metadata
    }).map_err(err)?;
    let start = start_immediately.unwrap_or(settings.auto_start_queue);
    if start { let _ = state.queue_tx.send(job.id.clone()); }
    if let Some(c) = state.pending_captures.lock().get_mut(&id) {
        c.status = "accepted".into(); c.job_id = Some(job.id.clone());
    }
    let _ = app.emit("job-added", job.clone());
    Ok(Some(job))
}

#[tauri::command]
pub fn close_capture_window(app: AppHandle, id: String) -> Result<(), String> {
    let suffix: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
    let label = format!("capture-{suffix}");
    if let Some(window) = app.get_webview_window(&label) { window.close().map_err(err)?; }
    Ok(())
}

#[tauri::command]
pub async fn telegram_login_start(state: State<'_, AppState>, label: String, api_id: i64, api_hash: String, phone: String) -> Result<Value, String> {
    if label.trim().is_empty() || api_id <= 0 || api_hash.trim().is_empty() || phone.trim().is_empty() { return Err("Label, API ID/hash, and phone are required".into()); }
    let id = Uuid::new_v4().to_string();
    let now = unix_timestamp();
    let session = state.data_dir.join("telegram/sessions").join(&id);
    let account = TelegramAccount {
        id:id.clone(), label:label.trim().into(), api_id, api_hash:api_hash.trim().into(), phone:phone.trim().into(),
        session_path:session.to_string_lossy().to_string(), created_at:now, last_used_at:now
    };
    state.db.add_account(&account).map_err(err)?;
    let settings = state.settings.read().clone();
    let result = state.telegram.rpc("login_start", json!({"account":account,"proxy_url":proxy(&settings)})).await;
    match result { Ok(v) => Ok(json!({"account_id":id,"result":v})), Err(e) => { let _=state.db.remove_account(&id); Err(err(e)) } }
}

#[tauri::command]
pub async fn telegram_login_bot(state: State<'_, AppState>, label: String, api_id: i64, api_hash: String, bot_token: String) -> Result<Value, String> {
    if label.trim().is_empty() || api_id <= 0 || api_hash.trim().is_empty() || bot_token.trim().len() < 15 || !bot_token.contains(':') {
        return Err("Bot label, API ID, API hash and a valid bot token are required".into());
    }
    let id = Uuid::new_v4().to_string();
    let now = unix_timestamp();
    let account = TelegramAccount {
        id:id.clone(), label:label.trim().into(), api_id, api_hash:api_hash.trim().into(), phone:"Bot account".into(),
        session_path:state.data_dir.join("telegram/sessions").join(&id).to_string_lossy().to_string(),
        created_at:now, last_used_at:now
    };
    state.db.add_account(&account).map_err(err)?;
    let settings = state.settings.read().clone();
    // Do not include the secret in errors or persisted account records.
    match state.telegram.rpc("login_bot", json!({"account":account,"bot_token":bot_token,"proxy_url":proxy(&settings)})).await {
        Ok(value) => Ok(json!({"account_id":id,"result":value})),
        Err(_) => {
            let _ = state.db.remove_account(&id);
            Err("Telegram bot authorization failed; verify credentials and proxy".into())
        }
    }
}

#[tauri::command]
pub async fn telegram_login_code(state: State<'_, AppState>, account_id: String, code: String) -> Result<Value, String> {
    tg_login_step(&state, &account_id, "login_code", json!({"code":code})).await
}
#[tauri::command]
pub async fn telegram_login_password(state: State<'_, AppState>, account_id: String, password: String) -> Result<Value, String> {
    tg_login_step(&state, &account_id, "login_password", json!({"password":password})).await
}

async fn tg_login_step(state: &AppState, id: &str, method: &str, extra: Value) -> Result<Value, String> {
    let account = state.db.account(id).map_err(err)?.ok_or_else(|| "Account not found".to_string())?;
    let settings = state.settings.read().clone();
    let mut map = extra.as_object().cloned().unwrap_or_default();
    map.insert("account".into(), serde_json::to_value(account).map_err(err)?);
    map.insert("proxy_url".into(), Value::String(proxy(&settings)));
    state.telegram.rpc(method, Value::Object(map)).await.map_err(err)
}

#[tauri::command]
pub fn telegram_accounts(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let rows = state.db.accounts().map_err(err)?;
    Ok(rows.into_iter().map(|a| json!({
        "id": a.id, "label": a.label, "phone": a.phone,
        "created_at": a.created_at, "last_used_at": a.last_used_at
    })).collect())
}

#[tauri::command]
pub async fn telegram_import_session(
    state: State<'_, AppState>, label: String, api_id: i64, api_hash: String, phone: Option<String>, source_path: String
) -> Result<Value, String> {
    if label.trim().is_empty() || api_id <= 0 || api_hash.trim().is_empty() { return Err("Label, API ID, and API hash are required".into()); }
    let source = PathBuf::from(source_path);
    if !source.is_file() { return Err("Selected Telethon .session file does not exist".into()); }
    let id = Uuid::new_v4().to_string();
    let now = unix_timestamp();
    let base = state.data_dir.join("telegram/sessions").join(&id);
    if let Some(parent) = base.parent() { tokio::fs::create_dir_all(parent).await.map_err(err)?; }
    let destination = base.with_extension("session");
    tokio::fs::copy(&source, &destination).await.map_err(err)?;
    let account = TelegramAccount {
        id:id.clone(), label:label.trim().into(), api_id, api_hash:api_hash.trim().into(), phone:phone.unwrap_or_default(),
        session_path:base.to_string_lossy().to_string(), created_at:now, last_used_at:now
    };
    if let Err(e) = state.db.add_account(&account) { let _=tokio::fs::remove_file(&destination).await; return Err(err(e)); }
    let settings = state.settings.read().clone();
    match state.telegram.rpc("check_connection", json!({"account":account,"proxy_url":proxy(&settings)})).await {
        Ok(v) => Ok(json!({"account_id":id,"result":v})),
        Err(e) => { let _=state.db.remove_account(&id); let _=tokio::fs::remove_file(&destination).await; Err(err(e)) }
    }
}

#[tauri::command]
pub async fn telegram_remove_account(state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    if let Some(a) = state.db.account(&account_id).map_err(err)? {
        state.telegram.rpc("forget_account", json!({"account":a.clone()})).await.map_err(err)?;
        let base = PathBuf::from(&a.session_path);
        let _ = std::fs::remove_file(base.with_extension("session"));
        let _ = std::fs::remove_file(base.with_extension("session-journal"));
    }
    state.db.remove_account(&account_id).map_err(err)
}

#[tauri::command]
pub async fn telegram_rpc(state: State<'_, AppState>, account_id: String, method: String, params: Value) -> Result<Value, String> {
    let allowed = ["check_connection","account_overview","bot_commands","list_chats","catalog_page","search_page","list_messages","search_messages","global_search","send_message","resolve_link","get_media_preview","list_media","archive_page","story_page","test_reply_rule","resolve_peer","watcher_cursor"];
    if !allowed.contains(&method.as_str()) { return Err("Telegram method is not exposed to the UI".into()); }
    let account = state.db.account(&account_id).map_err(err)?.ok_or_else(|| "Account not found".to_string())?;
    let settings = state.settings.read().clone();
    let mut map = params.as_object().cloned().unwrap_or_default();
    map.insert("account".into(), serde_json::to_value(account).map_err(err)?);
    map.insert("proxy_url".into(), Value::String(proxy(&settings)));
    if method == "get_media_preview" {
        map.insert("cache_dir".into(), Value::String(state.data_dir.join("telegram/previews").to_string_lossy().to_string()));
    }
    state.telegram.rpc(&method, Value::Object(map)).await.map_err(err)
}

fn enqueue_tg_inner(
    app: &AppHandle, state: &AppState, account_id: &str, peer_id: i64, message_id: i64, title: String,
    output_dir: Option<String>, list_id: Option<String>, batch_id: Option<String>
) -> Result<Job, String> {
    if peer_id == 0 || message_id <= 0 || state.db.account(account_id).map_err(err)?.is_none() { return Err("Invalid Telegram account or message selector".into()); }
    let settings = state.settings.read().clone();
    let job = state.db.insert_job(&NewJob {
        kind:"telegram".into(), title,
        source_url:format!("tg://{account_id}/{peer_id}/{message_id}"),
        output_path:output_dir.unwrap_or(settings.download_dir.clone()), list_id, batch_id, priority:Some(0),
        metadata:queue::make_telegram_metadata(account_id, peer_id, message_id)
    }).map_err(err)?;
    if settings.auto_start_queue { let _=state.queue_tx.send(job.id.clone()); }
    let _=app.emit("job-added",job.clone());
    Ok(job)
}

#[tauri::command]
pub fn telegram_enqueue_message(
    app: AppHandle, state: State<'_, AppState>, account_id: String, peer_id: i64, message_id: i64,
    title: String, output_dir: Option<String>, list_id: Option<String>
) -> Result<Job, String> {
    enqueue_tg_inner(&app, &state, &account_id, peer_id, message_id, title, output_dir, list_id, None)
}

#[tauri::command]
pub fn telegram_enqueue_messages(
    app: AppHandle, state: State<'_, AppState>, account_id: String, items: Vec<TelegramEnqueueItem>,
    output_dir: Option<String>, list_id: Option<String>
) -> Result<Vec<Job>, String> {
    if items.len() > 250 { return Err("Queue at most 250 Telegram items per request".into()); }
    if state.db.account(&account_id).map_err(err)?.is_none() { return Err("Account not found".into()); }
    // Validate all source selectors before any insert.
    for item in &items {
        let source = item.source_kind.as_deref().unwrap_or("message");
        let index = item.asset_index.unwrap_or(-1);
        if item.expected_media_id.as_ref().is_some_and(|v|v.len()>21 || v.parse::<i64>().is_err()) { return Err("Invalid media identity".into()); }
        if item.peer_id == 0 || item.message_id <= 0 || !matches!(source, "message" | "story") || !(-1..=999).contains(&index) || (source == "story" && index != -1) { return Err("Invalid Telegram media selector".into()); }
    }
    let batch = Uuid::new_v4().to_string();
    let settings = state.settings.read().clone();
    let mut jobs = Vec::new();
    for item in items {
        let source = item.source_kind.as_deref().unwrap_or("message");
        let index = item.asset_index.unwrap_or(-1);
        let url = queue::telegram_source_url(&account_id, item.peer_id, item.message_id, source, index);
        if item.skip_existing && state.db.latest_job_for_url(&url).map_err(err)?.is_some_and(|j| !matches!(j.status.as_str(), "failed" | "cancelled") && (j.status != "completed" || Path::new(&j.output_path).is_file())) { continue; }
        let mut metadata = queue::make_telegram_metadata(&account_id, item.peer_id, item.message_id);
        metadata["source_kind"] = json!(source);
        metadata["asset_index"] = json!(index);
        metadata["expected_media_id"] = json!(item.expected_media_id);
        let job = state.db.insert_job(&NewJob { kind:"telegram".into(), title:item.title, source_url:url,
            output_path:output_dir.clone().unwrap_or(settings.download_dir.clone()), list_id:list_id.clone(), batch_id:Some(batch.clone()), priority:Some(0), metadata }).map_err(err)?;
        if settings.auto_start_queue { let _ = state.queue_tx.send(job.id.clone()); }
        let _ = app.emit("job-added", job.clone());
        jobs.push(job);
    }
    Ok(jobs)
}

#[tauri::command]
pub fn telegram_automations(state: State<'_, AppState>) -> Result<Vec<TelegramAutomation>, String> { state.db.automations().map_err(err) }
#[tauri::command]
pub fn save_telegram_automation(state: State<'_, AppState>, rule: TelegramAutomation) -> Result<TelegramAutomation, String> {
    if rule.peer_id == 0 || state.db.account(&rule.account_id).map_err(err)?.is_none() || rule.caption_regex.as_ref().is_some_and(|r|r.len()>512) { return Err("Invalid Telegram watcher".into()); }
    let rule = automation::new_rule(rule); state.db.upsert_automation(&rule).map_err(err)?; Ok(rule)
}
#[tauri::command]
pub fn delete_telegram_automation(state: State<'_, AppState>, id: String) -> Result<(), String> { state.db.delete_automation(&id).map_err(err) }

#[tauri::command]
pub fn telegram_reply_rules(state: State<'_, AppState>) -> Result<Vec<TelegramReplyRule>, String> { state.db.reply_rules().map_err(err) }
#[tauri::command]
pub fn save_telegram_reply_rule(state: State<'_, AppState>, mut rule: TelegramReplyRule) -> Result<TelegramReplyRule, String> {
    if rule.id.is_empty(){rule.id=Uuid::new_v4().to_string();}
    if rule.created_at==0{rule.created_at=unix_timestamp();}
    if rule.interval_seconds<5{rule.interval_seconds=5;}
    if state.db.account(&rule.account_id).map_err(err)?.is_none() { return Err("Account not found".into()); }
    if rule.pattern.len()>512 || rule.response_text.chars().count()>4096 || !matches!(rule.match_mode.as_str(), "contains" | "equals" | "starts_with" | "ends_with" | "regex") || (!rule.download_media && rule.response_text.trim().is_empty()) { return Err("Invalid responder rule".into()); }
    if rule.peer_id==0 && !rule.only_private { return Err("Select a specific chat for group responders".into()); }
    rule.cooldown_seconds=rule.cooldown_seconds.clamp(0,3600);
    state.db.upsert_reply_rule(&rule).map_err(err)?;Ok(rule)
}
#[tauri::command]
pub fn delete_telegram_reply_rule(state: State<'_, AppState>, id:String)->Result<(),String>{state.db.delete_reply_rule(&id).map_err(err)}

#[tauri::command]
pub fn schedules(state: State<'_, AppState>) -> Result<Vec<Schedule>, String> { state.db.schedules().map_err(err) }
#[tauri::command]
pub fn save_schedule(state: State<'_, AppState>, mut schedule: Schedule) -> Result<Schedule, String> {
    if schedule.id.is_empty() { schedule.id = Uuid::new_v4().to_string(); }
    if schedule.created_at == 0 { schedule.created_at = unix_timestamp(); }
    if schedule.wake_before_seconds > 0 {
        let wake = schedule.run_at - schedule.wake_before_seconds;
        system::prepare_rtc_wake(wake).map_err(err)?;
    }
    state.db.upsert_schedule(&schedule).map_err(err)?;
    Ok(schedule)
}
#[tauri::command]
pub fn delete_schedule(state: State<'_, AppState>, id: String) -> Result<(), String> { state.db.delete_schedule(&id).map_err(err) }

fn smart_output_dir(settings:&AppSettings,filename:&str,raw_url:&str)->String{
    if !settings.smart_categories_enabled{return settings.download_dir.clone();}
    let lower=filename.to_ascii_lowercase();
    let host=Url::parse(raw_url).ok().and_then(|u|u.host_str().map(|h|h.to_ascii_lowercase())).unwrap_or_default();
    for rule in &settings.categories{
        let ext_match=rule.extensions.iter().any(|e|{let e=e.trim_start_matches('.').to_ascii_lowercase();lower.ends_with(&format!(".{e}"))||lower.ends_with(&e)});
        let domain_match=rule.domains.iter().any(|d|{let d=d.trim().trim_start_matches("*.").to_ascii_lowercase();!d.is_empty()&&(host==d||host.ends_with(&format!(".{d}")))});
        if ext_match||domain_match{return Path::new(&settings.download_dir).join(&rule.subdir).to_string_lossy().to_string();}
    }
    settings.download_dir.clone()
}

fn proxy(s: &AppSettings) -> String { if s.proxy_enabled { s.proxy_url.clone() } else { String::new() } }
fn is_youtube(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else { return false };
    if !matches!(url.scheme(), "http" | "https") { return false; }
    matches!(url.host_str().unwrap_or("").to_ascii_lowercase().as_str(),
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtu.be")
}
fn guess_name(raw: &str) -> String {
    Url::parse(raw).ok()
        .and_then(|u| u.path_segments().and_then(|mut x| x.next_back().map(|s| s.to_string())))
        .filter(|s| !s.is_empty()).unwrap_or_else(|| raw.to_string())
}
fn emit_job(app: &AppHandle, db: &std::sync::Arc<Db>, id: &str) {
    if let Ok(Some(job)) = db.get_job(id) { let _=app.emit("job-update", job); }
}
