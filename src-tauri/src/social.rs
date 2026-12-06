//! Source-aware Instagram and X/Twitter extraction. These pages are *not* direct HTTP files.
//! yt-dlp owns site-specific parsing; OmniGet owns validation, queueing and authentication.
use crate::{engine::http::ensure_proxy_reachable, models::AppSettings, tools::resource_tool};
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;
use tokio::process::Command;
use url::Url;

pub fn platform(raw: &str) -> Option<&'static str> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.username() != "" || url.password().is_some() { return None; }
    let host = url.host_str()?.to_ascii_lowercase();
    let path = url.path().split('/').filter(|s| !s.is_empty()).collect::<Vec<_>>();
    let instagram = matches!(host.as_str(), "instagram.com" | "www.instagram.com" | "m.instagram.com");
    if instagram && path.len() >= 2 && matches!(path[0], "p" | "reel" | "reels" | "tv" | "stories") { return Some("Instagram"); }
    let twitter = matches!(host.as_str(), "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com");
    if twitter && path.len() >= 3 && path[1] == "status" && path[2].bytes().all(|c| c.is_ascii_digit()) && !path[2].is_empty() { return Some("X / Twitter"); }
    None
}

pub async fn inspect(app: &AppHandle, raw: &str, settings: &AppSettings) -> Result<Value> {
    let source = platform(raw).ok_or_else(|| anyhow!("Paste a public Instagram post/reel or X/Twitter status URL"))?;
    ensure_proxy_reachable(settings).await?;
    let tool = resource_tool(app, "yt-dlp").ok_or_else(|| anyhow!("yt-dlp is required for social media extraction"))?;
    let mut command = Command::new(tool);
    command.args(["--dump-single-json", "--skip-download", "--flat-playlist", "--no-warnings", "--playlist-end", "30", "--socket-timeout", "8", "--retries", "1"]);
    if settings.proxy_enabled && !settings.proxy_url.trim().is_empty() { command.arg("--proxy").arg(settings.proxy_url.trim()); } else { command.arg("--proxy").arg(""); }
    command.arg(raw);
    let output = tokio::time::timeout(Duration::from_secs(35), command.kill_on_drop(true).output())
        .await.map_err(|_| anyhow!("Social media inspection timed out (35 seconds)"))?
        .context("failed to start yt-dlp")?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("Social extractor failed: {}", message.trim().chars().take(1200).collect::<String>()));
    }
    let doc: Value = serde_json::from_slice(&output.stdout).context("Invalid social media metadata")?;
    let title = doc.get("title").and_then(Value::as_str).unwrap_or("Social media");
    let uploader = doc.get("uploader").or_else(|| doc.get("channel")).and_then(Value::as_str).unwrap_or("");
    let thumbnail = doc.get("thumbnail").and_then(Value::as_str)
        .or_else(|| doc.get("thumbnails").and_then(Value::as_array)
            .and_then(|items| items.iter().rev().find_map(|i| i.get("url").and_then(Value::as_str))))
        .unwrap_or("");
    let mut entries = Vec::new();
    if let Some(children) = doc.get("entries").and_then(Value::as_array) {
        for item in children.iter().take(30) {
            let webpage_url = item.get("webpage_url").or_else(|| item.get("url")).and_then(Value::as_str).unwrap_or("");
            // A flat extractor may return only an opaque ID. Never queue it as a URL.
            if !webpage_url.starts_with("https://") && !webpage_url.starts_with("http://") { continue; }
            let poster = item.get("thumbnail").and_then(Value::as_str)
                .or_else(|| item.get("thumbnails").and_then(Value::as_array)
                    .and_then(|all| all.iter().rev().find_map(|i| i.get("url").and_then(Value::as_str))))
                .unwrap_or(thumbnail);
            entries.push(json!({"title":item.get("title").and_then(Value::as_str).unwrap_or(title),"url":webpage_url,"thumbnail":poster}));
        }
    }
    if entries.is_empty() { entries.push(json!({"title":title,"url":raw,"thumbnail":thumbnail})); }
    Ok(json!({"platform":source,"title":title,"uploader":uploader,"thumbnail":thumbnail,"url":raw,"entries":entries,"duration":doc.get("duration").and_then(Value::as_f64),"extractor":doc.get("extractor_key").and_then(Value::as_str).unwrap_or("")}))
}

#[cfg(test)]
mod tests {
    use super::platform;
    #[test]
    fn accepts_only_actual_social_posts() {
        assert_eq!(platform("https://www.instagram.com/reel/DA_12xZ/"), Some("Instagram"));
        assert_eq!(platform("https://x.com/author/status/1234567890"), Some("X / Twitter"));
        assert_eq!(platform("https://mobile.twitter.com/a/status/123"), Some("X / Twitter"));
        assert_eq!(platform("https://x.com.evil.test/a/status/123"), None);
        assert_eq!(platform("https://instagram.com.evil.test/p/abc"), None);
        assert_eq!(platform("https://instagram.com/explore"), None);
        assert_eq!(platform("file:///tmp/video"), None);
    }
}
