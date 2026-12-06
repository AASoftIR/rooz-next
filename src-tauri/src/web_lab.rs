use crate::{models::{AppSettings, PageAnalyzeRequest, PageAnalyzeResult}, tools::resource_tool};
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::process::Stdio;
use tauri::AppHandle;
use tokio::{io::AsyncWriteExt, process::Command};

pub async fn analyze(app: &AppHandle, req: PageAnalyzeRequest, settings: &AppSettings) -> Result<PageAnalyzeResult> {
    crate::engine::http::ensure_proxy_reachable(settings).await?;
    let worker = resource_tool(app, "web-lab-worker").ok_or_else(|| anyhow!("Smart Browser worker is missing from OmniGet resources"))?;
    let proxy = if settings.proxy_enabled { settings.proxy_url.clone() } else { String::new() };
    let payload = json!({
        "url": req.url,
        "query": req.query,
        "include_regex": req.include_regex,
        "exclude_regex": req.exclude_regex,
        "max_depth": req.max_depth,
        "same_origin": req.same_origin,
        "dynamic": req.dynamic,
        "smart_interact": req.smart_interact,
        "auto_scroll": req.auto_scroll,
        "proxy_url": proxy,
        "browser": settings.web_lab_browser.clone(),
        "timeout_seconds": settings.web_lab_timeout_seconds,
    });
    let mut child = Command::new(worker)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("failed to start Smart Browser worker")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(serde_json::to_string(&payload)?.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
    }
    let timeout = std::time::Duration::from_secs(settings.web_lab_timeout_seconds.max(10).min(120) + 25);
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| anyhow!("Smart Browser analysis timed out"))??;
    let text = String::from_utf8_lossy(&output.stdout);
    let value: Value = serde_json::from_str(text.trim()).with_context(|| format!("Smart Browser returned invalid JSON: {}", text.trim()))?;
    if !value.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let message = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Smart Browser failed")
            .to_owned();
        return Err(anyhow!(message));
    }
    serde_json::from_value(value.get("result").cloned().ok_or_else(|| anyhow!("Smart Browser result is missing"))?)
        .context("Smart Browser result shape is invalid")
}
