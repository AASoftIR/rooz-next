use crate::{
    capture_window,
    models::{BrowserCapture, BrowserResourceInput, NewJob},
    state::AppState,
};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use crate::clock::unix_timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Emitter, Manager};
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use url::Url;
use uuid::Uuid;

#[derive(Debug, Deserialize, Clone)]
struct CaptureRequest {
    token: String,
    url: String,
    filename: Option<String>,
    referrer: Option<String>,
    cookies: Option<String>,
    user_agent: Option<String>,
    list_id: Option<String>,
    content_type: Option<String>,
    size: Option<i64>,
    page_url: Option<String>,
    page_title: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DiscoveryRequest {
    token: String,
    resources: Vec<BrowserResourceInput>,
}

#[derive(Debug, Deserialize)]
struct TokenRequest {
    token: String,
}

#[derive(Debug, Serialize)]
struct CaptureResponse {
    ok: bool,
    job_id: Option<String>,
    capture_id: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StatusQuery {
    token: String,
    id: String,
}

#[derive(Debug, Serialize)]
struct StatusResponse {
    ok: bool,
    status: String,
    job_id: Option<String>,
    error: Option<String>,
}

#[derive(Clone)]
struct BridgeState {
    state: AppState,
    app: AppHandle,
}

pub fn spawn(state: AppState, app: AppHandle) {
    let port = state.settings.read().bridge_port;
    tauri::async_runtime::spawn(async move {
        let bridge = BridgeState { state, app };
        let router = Router::new()
            .route("/ping", get(ping))
            .route("/pair", get(pair))
            .route("/heartbeat", post(heartbeat))
            .route("/capture", post(capture))
            .route("/offer", post(offer))
            .route("/discover", post(discover))
            .route("/focus", post(focus_main))
            .route("/status", post(status))
            .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
            .layer(
                CorsLayer::new()
                    .allow_origin(AllowOrigin::predicate(|origin, _| origin.to_str().ok().is_some_and(pair_origin_allowed)))
                    .allow_methods(Any)
                    .allow_headers(Any),
            )
            // Axum takes ownership of its router state. Keep the original
            // BridgeState for fallback-port persistence and lifecycle signals.
            .with_state(bridge.clone());
        // An occupied or stale local port used to disable browser integration
        // silently for the entire desktop session. Try the configured port,
        // then the finite range already searched by the browser extension.
        let mut ports = vec![port];
        for candidate in 17991u16..=18000u16 {
            if !ports.contains(&candidate) {
                ports.push(candidate);
            }
        }
        let mut bound = None;
        for candidate in ports {
            let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), candidate);
            match tokio::net::TcpListener::bind(addr).await {
                Ok(listener) => { bound = Some((candidate, listener)); break; }
                Err(e) => eprintln!("OmniGet bridge: {addr} unavailable: {e}"),
            }
        }
        match bound {
            Some((actual_port, listener)) => {
                if actual_port != port {
                    let revised = {
                        let mut settings = bridge.state.settings.write();
                        settings.bridge_port = actual_port;
                        settings.clone()
                    };
                    if let Err(e) = bridge.state.db.save_app_settings(&revised) {
                        eprintln!("OmniGet: could not persist bridge fallback port: {e}");
                    }
                }
                bridge.state.bridge_listening.store(true, Ordering::Relaxed);
                let _ = bridge.app.emit("browser-bridge-listening", json!({"port":actual_port}));
                if let Err(e) = axum::serve(listener, router).await {
                    eprintln!("OmniGet browser bridge stopped: {e}");
                }
                bridge.state.bridge_listening.store(false, Ordering::Relaxed);
            }
            None => eprintln!("OmniGet: no loopback bridge ports available; check ports 17991–18000"),
        }
    });
}

async fn ping() -> Json<Value> {
    Json(json!({
        "ok":true,
        "app":"OmniGet",
        "version":6,
        "features":["capture","offer-window","status","resource-discovery","page-radar","focus-main","approved-pairing","heartbeat"]
    }))
}

/// Validate browser extension origin shape for desktop-approved loopback pairing.
/// Origin shape alone is not authentication; an explicit one-use window is required.
fn pair_origin_allowed(origin: &str) -> bool {
    Url::parse(origin).ok().is_some_and(|u| {
        matches!(u.scheme(), "chrome-extension" | "moz-extension")
            && u.host_str().is_some() && u.username().is_empty() && u.password().is_none()
            && u.port().is_none() && matches!(u.path(), "" | "/") && u.query().is_none() && u.fragment().is_none()
    })
}

async fn pair(
    State(bs): State<BridgeState>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    // Extension fetches may omit Origin. Pairing is nevertheless closed by
    // default and must be opened from the desktop. Consume the window once.
    if let Some(origin) = headers.get("origin") {
        let allowed = origin.to_str().ok().is_some_and(pair_origin_allowed);
        if !allowed {
            return Err((StatusCode::FORBIDDEN, Json(json!({"ok":false,"error":"Pairing requires an extension origin"}))));
        }
    }
    let now = unix_timestamp();
    let deadline = bs.state.pairing_until.load(Ordering::Acquire);
    if deadline <= now || bs.state.pairing_until.compare_exchange(deadline, 0, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err((StatusCode::FORBIDDEN, Json(json!({"ok":false,"error":"Open Web / IDM → Extension / pairing → Allow one pairing in OmniGet first"}))));
    }
    let settings = bs.state.settings.read();
    Ok(Json(json!({
        "ok": true,
        "app": "OmniGet",
        "token": settings.bridge_token,
        "port": settings.bridge_port
    })))
}

async fn heartbeat(
    State(bs): State<BridgeState>,
    Json(req): Json<TokenRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    if !authorized(&bs.state, &req.token) {
        return Err((StatusCode::UNAUTHORIZED, Json(json!({"ok": false, "error": "unauthorized"}))));
    }
    let now = unix_timestamp();
    bs.state.browser_last_seen.store(now, Ordering::Relaxed);
    let _ = bs.app.emit("browser-heartbeat", json!({"at": now}));
    Ok(Json(json!({"ok": true, "at": now})))
}

fn authorized(state: &AppState, token: &str) -> bool {
    let expected = state.settings.read().bridge_token.clone();
    let ok = !expected.is_empty() && token == expected;
    if ok {
        state.browser_last_seen.store(unix_timestamp(), Ordering::Relaxed);
    }
    ok
}

fn normalized(req: &CaptureRequest) -> Result<(Url, String), String> {
    let parsed = Url::parse(&req.url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() || req.url.len() > 8192 {
        return Err("Only HTTP(S) downloads can be captured".into());
    }
    let filename = req
        .filename
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            parsed
                .path_segments()
                .and_then(|mut s| s.next_back())
                .filter(|s| !s.is_empty())
                .unwrap_or("Browser download")
                .to_string()
        });
    Ok((parsed, filename))
}

fn capture_headers(req: &CaptureRequest) -> serde_json::Map<String, Value> {
    let mut headers = serde_json::Map::new();
    if let Some(v) = req.referrer.as_deref().filter(|s| !s.is_empty()) {
        headers.insert("referer".into(), Value::String(v.to_string()));
    }
    if let Some(v) = req.cookies.as_deref().filter(|s| !s.is_empty()) {
        headers.insert("cookie".into(), Value::String(v.to_string()));
    }
    if let Some(v) = req.user_agent.as_deref().filter(|s| !s.is_empty()) {
        headers.insert("user-agent".into(), Value::String(v.to_string()));
    }
    headers
}

fn smart_output_dir(settings: &crate::models::AppSettings, filename: &str, raw_url: &str) -> String {
    if !settings.smart_categories_enabled {
        return settings.download_dir.clone();
    }
    let lower = filename.to_ascii_lowercase();
    let host = Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    for rule in &settings.categories {
        let ext_match = rule.extensions.iter().any(|ext| {
            let ext = ext.trim_start_matches('.').to_ascii_lowercase();
            lower.ends_with(&format!(".{ext}")) || lower.ends_with(&ext)
        });
        let host_match = rule.domains.iter().any(|d| {
            let d = d.trim().trim_start_matches("*.").to_ascii_lowercase();
            !d.is_empty() && (host == d || host.ends_with(&format!(".{d}")))
        });
        if ext_match || host_match {
            return std::path::Path::new(&settings.download_dir)
                .join(&rule.subdir)
                .to_string_lossy()
                .to_string();
        }
    }
    settings.download_dir.clone()
}

fn enqueue_capture(bs: &BridgeState, req: &CaptureRequest) -> Result<String, String> {
    let (_parsed, filename) = normalized(req)?;
    let settings = bs.state.settings.read().clone();
    if matches!(settings.duplicate_policy.as_str(), "skip" | "reuse") {
        if let Ok(Some(existing)) = bs.state.db.latest_job_for_url(&req.url) {
            if settings.duplicate_policy == "reuse" || existing.status == "completed" {
                return Ok(existing.id);
            }
        }
    }
    let output = smart_output_dir(&settings, &filename, &req.url);
    let content_type = req.content_type.clone().unwrap_or_default();
    let lower_url = req.url.to_ascii_lowercase();
    let youtube_page = crate::youtube::is_youtube_page_url(&req.url);
    let is_stream = youtube_page || crate::social::platform(&req.url).is_some() || lower_url.contains(".m3u8") || lower_url.contains(".mpd")
        || content_type.to_ascii_lowercase().contains("mpegurl")
        || content_type.to_ascii_lowercase().contains("dash+xml");
    let headers = capture_headers(req);
    let metadata = if is_stream {
        json!({
            "generic_media":!youtube_page,"http_headers":headers,"captured_by":"browser-extension",
            "content_type":content_type,"page_url":req.page_url.clone().unwrap_or_default(),
            "page_title":req.page_title.clone().unwrap_or_default(),"reported_size":req.size.unwrap_or(0),
            "format":"bestvideo*+bestaudio/best",
            "output_is_dir":true
        })
    } else {
        json!({
            "headers":headers,"captured_by":"browser-extension","content_type":content_type,
            "page_url":req.page_url.clone().unwrap_or_default(),"page_title":req.page_title.clone().unwrap_or_default(),
            "reported_size":req.size.unwrap_or(0),
            "output_is_dir":true
        })
    };
    let new = NewJob {
        kind: if is_stream { "media".into() } else { "http".into() },
        title: filename,
        source_url: req.url.clone(),
        output_path: output,
        list_id: req.list_id.clone(),
        batch_id: None,
        priority: Some(0),
        metadata,
    };
    let job = bs.state.db.insert_job(&new).map_err(|e| e.to_string())?;
    if settings.auto_start_queue {
        let _ = bs.state.queue_tx.send(job.id.clone());
    }
    let _ = bs.app.emit("job-added", job.clone());
    Ok(job.id)
}

async fn capture(
    State(bs): State<BridgeState>,
    Json(req): Json<CaptureRequest>,
) -> (StatusCode, Json<CaptureResponse>) {
    if !authorized(&bs.state, &req.token) {
        return unauthorized_capture();
    }
    match enqueue_capture(&bs, &req) {
        Ok(job_id) => (
            StatusCode::OK,
            Json(CaptureResponse { ok: true, job_id: Some(job_id), capture_id: None, error: None }),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(CaptureResponse { ok: false, job_id: None, capture_id: None, error: Some(e) }),
        ),
    }
}

async fn offer(
    State(bs): State<BridgeState>,
    Json(req): Json<CaptureRequest>,
) -> (StatusCode, Json<CaptureResponse>) {
    if !authorized(&bs.state, &req.token) {
        return unauthorized_capture();
    }
    let (_parsed, filename) = match normalized(&req) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(CaptureResponse { ok: false, job_id: None, capture_id: None, error: Some(e) }),
            )
        }
    };
    cleanup(&bs.state);
    let id = Uuid::new_v4().to_string();
    let capture = BrowserCapture {
        id: id.clone(),
        url: req.url,
        filename,
        referrer: req.referrer.unwrap_or_default(),
        cookies: req.cookies.unwrap_or_default(),
        user_agent: req.user_agent.unwrap_or_default(),
        content_type: req.content_type.unwrap_or_default(),
        size: req.size.unwrap_or(0),
        page_url: req.page_url.unwrap_or_default(),
        page_title: req.page_title.unwrap_or_default(),
        status: "pending".into(),
        created_at: unix_timestamp(),
        job_id: None,
        error: None,
    };
    {
        let mut captures = bs.state.pending_captures.lock();
        if captures.len() >= 128 {
            return (StatusCode::TOO_MANY_REQUESTS, Json(CaptureResponse { ok: false, job_id: None, capture_id: None, error: Some("Too many pending browser offers".into()) }));
        }
        captures.insert(id.clone(), capture.clone());
    }

    // Prefer a real focused, always-on-top desktop window. If the window manager
    // or webview creation rejects it, fall back to the main-window modal event.
    let open_separate = bs.state.settings.read().browser_offer_window;
    let opened = open_separate && capture_window::show(&bs.app, &id).is_ok();
    let _ = bs.app.emit("browser-capture-created", capture.clone());
    if !opened {
        let _ = bs.app.emit("browser-capture-offer", capture);
    }
    (
        StatusCode::OK,
        Json(CaptureResponse { ok: true, job_id: None, capture_id: Some(id), error: None }),
    )
}

async fn discover(
    State(bs): State<BridgeState>,
    Json(req): Json<DiscoveryRequest>,
) -> (StatusCode, Json<Value>) {
    if !authorized(&bs.state, &req.token) {
        return (StatusCode::UNAUTHORIZED, Json(json!({"ok":false,"error":"Pairing token is invalid"})));
    }
    if !bs.state.settings.read().browser_discovery_enabled {
        return (StatusCode::OK, Json(json!({"ok":true,"stored":0,"disabled":true})));
    }
    let min_bytes = bs.state.settings.read().browser_media_min_bytes;
    let items = req
        .resources
        .into_iter()
        .filter(|r| r.size <= 0 || r.size >= min_bytes || matches!(r.kind.as_str(), "manifest" | "video" | "audio" | "file"))
        .filter(|r| r.url.len() <= 8192 && Url::parse(&r.url).ok().is_some_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some() && u.username().is_empty() && u.password().is_none()))
        .take(160)
        .collect::<Vec<_>>();
    match bs.state.db.upsert_browser_resources(&items) {
        Ok(stored) => {
            if !stored.is_empty() {
                let _ = bs.app.emit("browser-resources", stored.clone());
            }
            (StatusCode::OK, Json(json!({"ok":true,"stored":stored.len()})))
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":e.to_string()}))),
    }
}

#[derive(Debug, Deserialize)]
struct FocusRequest { token: String, page: Option<String>, page_url: Option<String> }

async fn focus_main(State(bs): State<BridgeState>, Json(req): Json<FocusRequest>) -> (StatusCode, Json<Value>) {
    if !authorized(&bs.state, &req.token) {
        return (StatusCode::UNAUTHORIZED, Json(json!({"ok":false,"error":"Pairing token is invalid"})));
    }
    if let Some(window) = bs.app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = bs.app.emit("browser-focus", json!({"page":req.page.unwrap_or_else(||"browser".into()),"page_url":req.page_url.unwrap_or_default()}));
    (StatusCode::OK, Json(json!({"ok":true})))
}

async fn status(
    State(bs): State<BridgeState>,
    Json(q): Json<StatusQuery>,
) -> (StatusCode, Json<StatusResponse>) {
    if !authorized(&bs.state, &q.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(StatusResponse { ok: false, status: "unauthorized".into(), job_id: None, error: Some("Pairing token is invalid".into()) }),
        );
    }
    cleanup(&bs.state);
    let capture = bs.state.pending_captures.lock().get(&q.id).cloned();
    match capture {
        Some(c) => (
            StatusCode::OK,
            Json(StatusResponse { ok: true, status: c.status, job_id: c.job_id, error: c.error }),
        ),
        None => (
            StatusCode::NOT_FOUND,
            Json(StatusResponse { ok: false, status: "missing".into(), job_id: None, error: Some("Capture request expired".into()) }),
        ),
    }
}

fn unauthorized_capture() -> (StatusCode, Json<CaptureResponse>) {
    (
        StatusCode::UNAUTHORIZED,
        Json(CaptureResponse { ok: false, job_id: None, capture_id: None, error: Some("Pairing token is invalid".into()) }),
    )
}

fn cleanup(state: &AppState) {
    let cutoff = unix_timestamp() - 600;
    state.pending_captures.lock().retain(|_, c| c.created_at >= cutoff);
}

#[cfg(test)]
mod security_tests {
    use super::pair_origin_allowed;
    #[test]
    fn pairing_accepts_only_extension_origin_shapes() {
        assert!(pair_origin_allowed("chrome-extension://abcdefghijklmnop"));
        assert!(pair_origin_allowed("moz-extension://11111111-1111-1111-1111-111111111111"));
        for origin in ["https://evil.test", "http://tauri.localhost.evil.test", "null", "chrome-extension://foo/path", "chrome-extension://foo?x=1", "chrome-extension://user@foo"] {
            assert!(!pair_origin_allowed(origin), "unexpected allowed origin: {origin}");
        }
    }
}
