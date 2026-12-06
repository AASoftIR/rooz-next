use crate::{
    engine::http::ensure_proxy_reachable,
    models::{AppSettings, Job, JobPatch, YouTubeInspectEntry, YouTubeInspectResult},
    state::AppState,
    tools::resource_tool,
};
use anyhow::{anyhow, Context, Result};
use crate::clock::unix_timestamp;
use futures_util::future::join_all;
use regex::Regex;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;
use url::Url;

const INSPECT_TIMEOUT: Duration = Duration::from_secs(20);

// Centralized YouTube page detection: a watch page is a yt-dlp target,
// never an ordinary HTTP file (otherwise OmniGet would download HTML).
pub fn is_youtube_page_url(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false };
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let path = u.path();
    let id = if host == "youtu.be" {
        path.trim_matches('/').to_string()
    } else if matches!(host.as_str(), "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com") {
        if path == "/watch" {
            u.query_pairs().find(|(key, _)| key == "v").map(|(_, id)| id.into_owned()).unwrap_or_default()
        } else {
            let parts = path.split('/').filter(|part| !part.is_empty()).collect::<Vec<_>>();
            if parts.len() == 2 && matches!(parts[0], "shorts" | "live" | "embed") { parts[1].to_string() } else { String::new() }
        }
    } else { String::new() };
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[derive(Debug)]
struct BrowserCookieCandidate {
    spec: String,
    modified: u128,
}

fn cookie_mtime(path: &Path) -> u128 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn push_profile_candidate(out: &mut Vec<BrowserCookieCandidate>, browser: &str, profile: &Path, cookie_db: &Path) {
    if !cookie_db.is_file() {
        return;
    }
    out.push(BrowserCookieCandidate {
        spec: format!("{browser}:{}", profile.to_string_lossy()),
        modified: cookie_mtime(cookie_db),
    });
}

fn scan_firefox_root(out: &mut Vec<BrowserCookieCandidate>, root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let profile = entry.path();
        if !profile.is_dir() {
            continue;
        }
        push_profile_candidate(out, "firefox", &profile, &profile.join("cookies.sqlite"));
    }
}

fn scan_chromium_root(out: &mut Vec<BrowserCookieCandidate>, browser: &str, root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let profile = entry.path();
        if !profile.is_dir() {
            continue;
        }
        let Some(name) = profile.file_name().and_then(|n| n.to_str()) else { continue };
        if name != "Default" && !name.starts_with("Profile ") {
            continue;
        }
        let network_cookie = profile.join("Network/Cookies");
        let legacy_cookie = profile.join("Cookies");
        if network_cookie.is_file() {
            push_profile_candidate(out, browser, &profile, &network_cookie);
        } else if legacy_cookie.is_file() {
            push_profile_candidate(out, browser, &profile, &legacy_cookie);
        }
    }
}

/// Return concrete yt-dlp `--cookies-from-browser` specs, newest cookie DB first.
/// Using the actual profile path is important on Arch when Firefox/Chromium is
/// installed through Flatpak or when multiple profiles exist.
pub fn detected_browsers() -> Vec<String> {
    let Some(home) = dirs::home_dir() else { return Vec::new() };
    let mut found = Vec::<BrowserCookieCandidate>::new();

    for root in [
        home.join(".mozilla/firefox"),
        home.join(".var/app/org.mozilla.firefox/.mozilla/firefox"),
    ] {
        scan_firefox_root(&mut found, &root);
    }

    for (browser, roots) in [
        ("brave", vec![
            home.join(".config/BraveSoftware/Brave-Browser"),
            home.join(".var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser"),
        ]),
        ("chromium", vec![
            home.join(".config/chromium"),
            home.join(".var/app/org.chromium.Chromium/config/chromium"),
        ]),
        ("chrome", vec![
            home.join(".config/google-chrome"),
            home.join(".var/app/com.google.Chrome/config/google-chrome"),
        ]),
        ("vivaldi", vec![home.join(".config/vivaldi")]),
        ("edge", vec![home.join(".config/microsoft-edge")]),
    ] {
        for root in roots {
            scan_chromium_root(&mut found, browser, &root);
        }
    }

    found.sort_by(|a, b| b.modified.cmp(&a.modified));
    let mut seen = HashSet::new();
    found
        .into_iter()
        .filter_map(|candidate| seen.insert(candidate.spec.clone()).then_some(candidate.spec))
        .collect()
}

fn browser_source(name: &str) -> String { format!("browser:{name}") }
fn file_source(path: &str) -> String { format!("file:{path}") }

fn preferred_sources(settings: &AppSettings) -> Vec<Option<String>> {
    match settings.youtube_cookie_mode.as_str() {
        "none" => vec![None],
        "browser" => {
            if settings.youtube_cookies_browser.trim().is_empty() {
                detected_browsers()
                    .into_iter()
                    .next()
                    .map(|b| vec![Some(browser_source(&b))])
                    .unwrap_or_else(|| vec![None])
            } else {
                vec![Some(browser_source(settings.youtube_cookies_browser.trim()))]
            }
        }
        "file" => {
            if settings.youtube_cookies_file.trim().is_empty() { vec![None] }
            else { vec![Some(file_source(settings.youtube_cookies_file.trim()))] }
        }
        _ => {
            // Auto mode should behave like NetGlass: use a real browser cookie
            // profile immediately, not make one unauthenticated request first and
            // only retry after YouTube rejects it. This is both faster and more
            // reliable for logged-in/age-gated/anti-bot requests.
            // Do not serially try every stale browser profile. The scanner is
            // already ordered by cookie DB freshness; the three newest profiles
            // cover real-world multi-browser setups without turning one inspect
            // into a minute-long fallback chain.
            let mut out = detected_browsers()
                .into_iter()
                .take(3)
                .map(|b| Some(browser_source(&b)))
                .collect::<Vec<_>>();
            if !settings.youtube_cookies_file.trim().is_empty()
                && Path::new(settings.youtube_cookies_file.trim()).is_file()
            {
                out.push(Some(file_source(settings.youtube_cookies_file.trim())));
            }
            out.push(None);
            out
        }
    }
}

fn cookie_fallback_error(message: &str) -> bool {
    let s = message.to_ascii_lowercase();
    [
        "sign in",
        "not a bot",
        "cookies",
        "cookie",
        "login",
        "authentication",
        "age-restricted",
        "age restricted",
        "http error 403",
        "http 403",
        "keyring",
        "decrypt",
        "database is locked",
        "could not copy chrome cookie",
    ]
    .iter()
    .any(|needle| s.contains(needle))
}

fn fatal_network_error(message: &str) -> bool {
    let s = message.to_ascii_lowercase();
    [
        "connection refused",
        "network is unreachable",
        "name or service not known",
        "temporary failure in name resolution",
        "proxyerror",
        "failed to establish a new connection",
    ]
    .iter()
    .any(|needle| s.contains(needle))
}

fn decorate_network_error(message: &str, settings: &AppSettings) -> String {
    if settings.proxy_enabled && !settings.proxy_url.trim().is_empty() && message.to_ascii_lowercase().contains("connection refused") {
        format!("Configured proxy refused the YouTube connection ({}). Check Settings → Network or disable the explicit proxy.\n{message}", settings.proxy_url)
    } else { message.to_string() }
}

pub async fn inspect(app: &AppHandle, url: &str, settings: &AppSettings) -> Result<YouTubeInspectResult> {
    if url.trim().is_empty() { return Err(anyhow!("Paste a YouTube URL first")); }
    ensure_proxy_reachable(settings).await?;
    let ytdlp = resource_tool(app, "yt-dlp").ok_or_else(|| anyhow!("yt-dlp is missing from OmniGet resources"))?;
    let (primary, cookie_source) = dump_json_with_fallback(app, &ytdlp, url, settings, None).await?;

    if let Some(base) = youtube_channel_base(url) {
        let title = primary.get("channel")
            .or_else(|| primary.get("uploader"))
            .or_else(|| primary.get("title"))
            .and_then(Value::as_str).unwrap_or("YouTube channel").to_string();
        let tabs = ["videos", "shorts", "streams", "playlists"];
        let urls = tabs.into_iter().map(|tab| format!("{base}/{tab}")).collect::<Vec<_>>();
        let jobs = urls.iter().map(|u| dump_json_with_fallback(app, &ytdlp, u, settings, cookie_source.as_deref()));
        let results = join_all(jobs).await;
        let mut entries = Vec::new();
        for (index, result) in results.into_iter().enumerate() {
            if let Ok((value, _)) = result {
                if tabs[index] == "playlists" { collect_playlist_entries(&value, &mut entries); }
                else { collect_leaf_entries(&value, &mut entries); }
            }
        }
        if entries.is_empty() { collect_leaf_entries(&primary, &mut entries); }
        dedupe_entries(&mut entries);
        let truncated = entries.len() >= settings.youtube_inspect_limit;
        entries.truncate(settings.youtube_inspect_limit);
        return Ok(YouTubeInspectResult {
            title,
            source_type: "channel".into(),
            webpage_url: base,
            thumbnail: best_thumbnail(&primary),
            entries,
            cookie_source,
            truncated,
        });
    }

    let mut result = parse_inspect(primary, url, settings.youtube_inspect_limit);
    result.cookie_source = cookie_source;
    Ok(result)
}

async fn dump_json_with_fallback(
    app: &AppHandle,
    ytdlp: &Path,
    url: &str,
    settings: &AppSettings,
    preferred: Option<&str>,
) -> Result<(Value, Option<String>)> {
    let sources = if let Some(p) = preferred { vec![Some(p.to_string())] } else { preferred_sources(settings) };
    let auto_mode = settings.youtube_cookie_mode == "auto" && preferred.is_none();
    let mut errors = Vec::new();
    for source in sources {
        match dump_json_once(app, ytdlp, url, settings, source.as_deref()).await {
            Ok(value) => return Ok((value, source)),
            Err(e) => {
                let message = e.to_string();
                errors.push(match &source { Some(s) => format!("{s}: {message}"), None => message.clone() });
                // In Auto mode only rotate through more browser profiles when
                // the failure is actually authentication/cookie-related.  An
                // unsupported URL, extractor error or other generic failure must
                // not become three serial 20-second cookie attempts.
                if !auto_mode || fatal_network_error(&message) || !cookie_fallback_error(&message) {
                    return Err(anyhow!(decorate_network_error(&message, settings)));
                }
            }
        }
    }
    Err(anyhow!(decorate_network_error(&errors.join("\n---\n"), settings)))
}

async fn dump_json_once(
    app: &AppHandle,
    ytdlp: &Path,
    url: &str,
    settings: &AppSettings,
    cookie_source: Option<&str>,
) -> Result<Value> {
    let mut cmd = Command::new(ytdlp);
    cmd.args([
        "--dump-single-json", "--flat-playlist", "--skip-download", "--no-warnings",
        "--ignore-errors", "--socket-timeout", "8", "--retries", "1", "--playlist-end"
    ])
    .arg(settings.youtube_inspect_limit.max(20).min(500).to_string());
    apply_runtime(app, &mut cmd);
    apply_network_and_cookies(&mut cmd, settings, cookie_source);
    cmd.arg(url);
    let output = tokio::time::timeout(INSPECT_TIMEOUT, cmd.output())
        .await.map_err(|_| anyhow!("YouTube inspection timed out after {} seconds", INSPECT_TIMEOUT.as_secs()))?
        .context("failed to run yt-dlp")?;
    if !output.status.success() {
        return Err(anyhow!("yt-dlp inspect failed: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    if output.stdout.is_empty() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!("yt-dlp returned no metadata{}", if err.trim().is_empty() { "".into() } else { format!(": {}", err.trim()) }));
    }
    serde_json::from_slice(&output.stdout).context("yt-dlp returned invalid JSON")
}

fn apply_runtime(app: &AppHandle, cmd: &mut Command) {
    if let Some(deno) = resource_tool(app, "deno") {
        cmd.arg("--js-runtimes").arg(format!("deno:{}", deno.to_string_lossy()));
    } else if which::which("node").is_ok() {
        cmd.args(["--no-js-runtimes", "--js-runtimes", "node"]);
    }
}

fn apply_network_and_cookies(cmd: &mut Command, settings: &AppSettings, source: Option<&str>) {
    if settings.proxy_enabled && !settings.proxy_url.trim().is_empty() {
        cmd.arg("--proxy").arg(settings.proxy_url.trim());
    } else { cmd.arg("--proxy").arg(""); }
    if let Some(source) = source {
        if let Some(browser) = source.strip_prefix("browser:") {
            cmd.arg("--cookies-from-browser").arg(browser);
        } else if let Some(path) = source.strip_prefix("file:") {
            cmd.arg("--cookies").arg(path);
        }
    }
}

fn default_cookie_source(settings: &AppSettings) -> Option<String> {
    match settings.youtube_cookie_mode.as_str() {
        "browser" if !settings.youtube_cookies_browser.trim().is_empty() => Some(browser_source(settings.youtube_cookies_browser.trim())),
        "file" if !settings.youtube_cookies_file.trim().is_empty() => Some(file_source(settings.youtube_cookies_file.trim())),
        "auto" => detected_browsers()
            .into_iter()
            .next()
            .map(|b| browser_source(&b))
            .or_else(|| {
                (!settings.youtube_cookies_file.trim().is_empty()
                    && Path::new(settings.youtube_cookies_file.trim()).is_file())
                    .then(|| file_source(settings.youtube_cookies_file.trim()))
            }),
        _ => None,
    }
}

fn youtube_channel_base(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?.trim_start_matches("www.").to_ascii_lowercase();
    if host != "youtube.com" && host != "m.youtube.com" { return None; }
    let segments = url.path_segments()?.filter(|s| !s.is_empty()).collect::<Vec<_>>();
    if segments.is_empty() { return None; }
    let tab = |s: &str| matches!(s, "videos" | "shorts" | "streams" | "featured" | "live" | "playlists");
    let base_path = if segments[0].starts_with('@') {
        if segments.len() == 1 || (segments.len() == 2 && tab(segments[1])) { format!("/{}", segments[0]) } else { return None; }
    } else if matches!(segments[0], "channel" | "c" | "user") && segments.len() >= 2 {
        if segments.len() == 2 || (segments.len() == 3 && tab(segments[2])) { format!("/{}/{}", segments[0], segments[1]) } else { return None; }
    } else { return None; };
    Some(format!("https://www.youtube.com{base_path}"))
}

fn parse_inspect(v: Value, url: &str, limit: usize) -> YouTubeInspectResult {
    let source_type = match v.get("_type").and_then(Value::as_str) { Some("playlist") => "collection", _ => "video" }.to_string();
    let title = v.get("title").and_then(Value::as_str).unwrap_or("YouTube").to_string();
    let webpage_url = v.get("webpage_url").and_then(Value::as_str).unwrap_or(url).to_string();
    let thumbnail = best_thumbnail(&v);
    let mut entries = Vec::new();
    collect_leaf_entries(&v, &mut entries);
    dedupe_entries(&mut entries);
    if entries.is_empty() && source_type == "video" {
        if let Some(entry) = entry_from_value(&v) { entries.push(entry); }
    }
    let truncated = entries.len() >= limit;
    entries.truncate(limit);
    YouTubeInspectResult { title, source_type, webpage_url, thumbnail, entries, cookie_source: None, truncated }
}

fn collect_leaf_entries(v: &Value, out: &mut Vec<YouTubeInspectEntry>) {
    if let Some(items) = v.get("entries").and_then(Value::as_array) {
        for item in items.iter().filter(|x| !x.is_null()) {
            if item.get("entries").and_then(Value::as_array).is_some() {
                collect_leaf_entries(item, out);
            } else if let Some(entry) = entry_from_value(item) {
                let looks_like_video = !entry.id.is_empty()
                    && (entry.webpage_url.contains("watch?v=") || entry.webpage_url.contains("/shorts/")
                        || entry.webpage_url.contains("youtu.be/") || item.get("duration").is_some()
                        || item.get("ie_key").and_then(Value::as_str) == Some("Youtube"));
                if looks_like_video { out.push(entry); }
            }
        }
    }
}


fn collect_playlist_entries(v: &Value, out: &mut Vec<YouTubeInspectEntry>) {
    let Some(items) = v.get("entries").and_then(Value::as_array) else { return; };
    for item in items.iter().filter(|x| !x.is_null()) {
        let id = item.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let raw = item.get("webpage_url").or_else(|| item.get("url")).and_then(Value::as_str).unwrap_or_default();
        let ie = item.get("ie_key").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
        let is_playlist = raw.contains("playlist?list=") || ie.contains("playlist") || item.get("_type").and_then(Value::as_str) == Some("url") && raw.contains("list=");
        if !is_playlist && id.len() < 10 { continue; }
        let webpage_url = if raw.starts_with("http://") || raw.starts_with("https://") {
            raw.to_string()
        } else if !id.is_empty() {
            format!("https://www.youtube.com/playlist?list={id}")
        } else { continue; };
        let title = item.get("title").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("YouTube playlist").to_string();
        out.push(YouTubeInspectEntry {
            id: if id.is_empty() { webpage_url.clone() } else { id },
            title,
            url: webpage_url.clone(),
            webpage_url,
            duration: None,
            uploader: item.get("uploader").or_else(|| item.get("channel")).and_then(Value::as_str).map(ToString::to_string),
            thumbnail: best_thumbnail(item),
            entry_type: "playlist".into(),
        });
    }
}

fn entry_from_value(item: &Value) -> Option<YouTubeInspectEntry> {
    let id = item.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let raw_url = item.get("url").and_then(Value::as_str).unwrap_or_default();
    let web = item.get("webpage_url").and_then(Value::as_str).map(ToString::to_string)
        .or_else(|| if raw_url.starts_with("http://") || raw_url.starts_with("https://") { Some(raw_url.to_string()) }
            else if !id.is_empty() { Some(format!("https://www.youtube.com/watch?v={id}")) } else { None })?;
    let title = item.get("title").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(&id).to_string();
    if title.is_empty() && id.is_empty() { return None; }
    let entry_type = if web.contains("/shorts/") || item.get("ie_key").and_then(Value::as_str) == Some("YoutubeShorts") { "short" }
        else if item.get("live_status").and_then(Value::as_str).map(|s| s.contains("live")).unwrap_or(false) { "live" }
        else { "video" }.to_string();
    Some(YouTubeInspectEntry {
        id:id.clone(), title, url:if raw_url.is_empty(){web.clone()}else{raw_url.to_string()}, webpage_url:web,
        duration:item.get("duration").and_then(Value::as_f64),
        uploader:item.get("uploader").or_else(||item.get("channel")).and_then(Value::as_str).map(ToString::to_string),
        thumbnail:best_thumbnail(item).or_else(||youtube_fallback_thumbnail(&id)), entry_type
    })
}

fn dedupe_entries(entries: &mut Vec<YouTubeInspectEntry>) {
    let mut seen = HashSet::new();
    entries.retain(|e| seen.insert(if !e.id.is_empty(){e.id.clone()}else{e.webpage_url.clone()}));
}
fn youtube_fallback_thumbnail(id:&str)->Option<String>{(!id.is_empty()).then(||format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"))}
fn best_thumbnail(v:&Value)->Option<String>{
    if let Some(s)=v.get("thumbnail").and_then(Value::as_str).filter(|s|!s.is_empty()){return Some(s.to_string());}
    v.get("thumbnails").and_then(Value::as_array).and_then(|a|a.iter().rev().find_map(|t|t.get("url").and_then(Value::as_str).filter(|s|!s.is_empty()).map(ToString::to_string)))
}

pub async fn run_job(state: AppState, app: AppHandle, job: Job, cancel: CancellationToken) -> Result<()> {
    let ytdlp = resource_tool(&app, "yt-dlp").ok_or_else(|| anyhow!("yt-dlp is missing"))?;
    let settings = state.settings.read().clone();
    ensure_proxy_reachable(&settings).await?;
    let meta = &job.metadata;
    let format = meta.get("format").and_then(Value::as_str).unwrap_or("bestvideo*+bestaudio/best");
    let audio_only = meta.get("audio_only").and_then(Value::as_bool).unwrap_or(false);
    let audio_format = meta.get("audio_format").and_then(Value::as_str).unwrap_or("mp3");
    let subtitles = meta.get("subtitles").and_then(Value::as_bool).unwrap_or(false);
    let sponsorblock = meta.get("sponsorblock").and_then(Value::as_bool).unwrap_or(false);
    let generic_media = meta.get("generic_media").and_then(Value::as_bool).unwrap_or(false);
    let archive = meta.get("download_archive").and_then(Value::as_bool).unwrap_or(false);
    let split_chapters = meta.get("split_chapters").and_then(Value::as_bool).unwrap_or(false);
    let write_description = meta.get("write_description").and_then(Value::as_bool).unwrap_or(false);
    let subtitle_languages = meta.get("subtitle_languages").and_then(Value::as_str).unwrap_or("en.*,fa.*,fr.*");
    let cookie_source = meta.get("cookie_source").and_then(Value::as_str).map(ToString::to_string)
        .or_else(|| if generic_media { None } else { default_cookie_source(&settings) });
    let out_dir = Path::new(&job.output_path);
    tokio::fs::create_dir_all(out_dir).await?;
    // Extraction/authentication can take a few seconds before media bytes exist.
    // Keep this phase as `starting` rather than lying to the UI with a 0% download.
    state.db.update_job(&job.id,&JobPatch{status:Some("starting".into()),progress:Some(0.0),speed_bps:Some(0),eta_seconds:Some(0),error:Some(None),..Default::default()})?;
    emit(&state,&app,&job.id);

    let mut cmd=Command::new(ytdlp);
    cmd.args([
        "--newline","--progress","--no-colors","--no-simulate","--continue","--part",
        "--retries","5","--fragment-retries","5","--extractor-retries","2",
        "--file-access-retries","3","--socket-timeout","15","--progress-delta","0.25",
        "--retry-sleep","http:exp=1:5","--retry-sleep","fragment:exp=1:5",
        "--throttled-rate","100K","--concurrent-fragments"
    ])
        .arg(settings.youtube_concurrent_fragments.max(1).to_string())
        .arg("--progress-template")
        .arg("download:OMNIGET_PROGRESS:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s")
        .arg("--print").arg("before_dl:OMNIGET_PHASE:download")
        .arg("--no-mtime")
        .arg("-P").arg(out_dir);
    // Social carousels can contain multiple clips at one explicitly selected URL.
    if meta.get("social_platform").is_none() { cmd.arg("--no-playlist"); }
    if generic_media {
        cmd.arg("-o").arg("%(title,display_id|stream).180B [%(id,extractor_key|media)s].%(ext)s");
    } else {
        cmd.args(["--embed-thumbnail","--embed-metadata"])
            .arg("-o").arg("%(uploader,channel|Unknown)s/%(title).180B [%(id)s].%(ext)s");
    }
    // Archive is local to the destination; it skips already completed video IDs
    // on future runs, rather than re-downloading multi-GiB playlists.
    if archive && !generic_media { cmd.arg("--download-archive").arg(out_dir.join(".omniget-yt-archive.txt")); }
    if split_chapters && !audio_only { cmd.arg("--split-chapters"); }
    if write_description { cmd.arg("--write-description"); }
    if meta.get("write_thumbnail").and_then(Value::as_bool).unwrap_or(false) { cmd.arg("--write-thumbnail"); }
    if meta.get("write_info_json").and_then(Value::as_bool).unwrap_or(false) { cmd.args(["--write-info-json", "--clean-info-json"]); }
    if let Some(section)=meta.get("clip_section").and_then(Value::as_str) { cmd.arg("--download-sections").arg(section); }
    if !audio_only { cmd.arg("--embed-chapters"); }
    apply_runtime(&app,&mut cmd);
    apply_network_and_cookies(&mut cmd,&settings,cookie_source.as_deref());
    if let Some(headers) = meta.get("http_headers").and_then(Value::as_object) {
        for (name, value) in headers {
            if let Some(value) = value.as_str().filter(|v| !v.is_empty()) {
                cmd.arg("--add-headers").arg(format!("{name}:{value}"));
            }
        }
    }
    if audio_only {
        cmd.args(["-x","--audio-format",audio_format,"--audio-quality","0"]);
    } else {
        cmd.arg("-f").arg(format).arg("--merge-output-format").arg(meta.get("merge_container").and_then(Value::as_str).filter(|v| matches!(*v,"mkv"|"mp4"|"webm")).unwrap_or("mkv"));
    }
    if subtitles {
        // A bounded language selection prevents hundreds of unrelated auto-sub files.
        cmd.args(["--write-subs","--write-auto-subs","--sub-langs",subtitle_languages,"--embed-subs"]);
        if let Some(fmt)=meta.get("subtitle_format").and_then(Value::as_str).filter(|v| matches!(*v,"srt"|"vtt"|"ass")) { cmd.arg("--convert-subs").arg(fmt); }
    }
    if sponsorblock { cmd.args(["--sponsorblock-mark","all"]); }
    cmd.arg("--print").arg("after_move:OMNIGET_FILE:%(filepath)s").arg(&job.source_url)
        .stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);

    let mut child=cmd.spawn().context("failed to start yt-dlp")?;
    let stdout=child.stdout.take().ok_or_else(||anyhow!("yt-dlp stdout unavailable"))?;
    let stderr=child.stderr.take().ok_or_else(||anyhow!("yt-dlp stderr unavailable"))?;
    let mut out_lines=BufReader::new(stdout).lines();
    let mut err_lines=BufReader::new(stderr).lines();
    let progress_re=Regex::new(r"\[download\]\s+([0-9.]+)%").unwrap();
    let speed_re=Regex::new(r"at\s+([0-9.]+)([KMG]i?B)/s").unwrap();
    let mut last_emit=Instant::now()-Duration::from_secs(1);
    let mut final_path:Option<String>=None;
    let mut error_lines:Vec<String>=Vec::new();
    let mut stdout_done=false;
    let mut stderr_done=false;
    while !stdout_done || !stderr_done {
        tokio::select! {
            _ = cancel.cancelled() => { let _=child.kill().await; return Err(anyhow!("cancelled")); }
            line = out_lines.next_line(), if !stdout_done => {
                match line? {
                    Some(line)=>{
                        if let Some(p)=line.strip_prefix("OMNIGET_FILE:"){final_path=Some(p.trim().to_string());}
                        if line.trim()=="OMNIGET_PHASE:download"{
                            state.db.update_job(&job.id,&JobPatch{status:Some("downloading".into()),..Default::default()})?;
                            emit(&state,&app,&job.id);
                        }
                        let _ = update_progress_from_line(&state,&app,&job.id,&line,&progress_re,&speed_re,&mut last_emit)?;
                    }
                    None=>stdout_done=true,
                }
            }
            line = err_lines.next_line(), if !stderr_done => {
                match line? {
                    Some(line)=>{
                        if update_progress_from_line(&state,&app,&job.id,&line,&progress_re,&speed_re,&mut last_emit)? { continue; }
                        let trimmed=line.trim();
                        if !trimmed.is_empty(){
                            error_lines.push(trimmed.to_string());
                            if error_lines.len()>50{error_lines.remove(0);}
                        }
                    }
                    None=>stderr_done=true,
                }
            }
        }
    }
    let status=child.wait().await?;
    if !status.success(){
        let detail=if error_lines.is_empty(){"yt-dlp exited without a diagnostic message".to_string()}else{error_lines.join("\n")};
        return Err(anyhow!(decorate_network_error(&detail,&settings)));
    }
    let output_path=final_path.unwrap_or_else(||out_dir.to_string_lossy().to_string());
    let size=std::fs::metadata(&output_path).map(|m|m.len() as i64).unwrap_or(0);
    state.db.update_job(&job.id,&JobPatch{status:Some("completed".into()),progress:Some(100.0),downloaded_bytes:Some(size),total_bytes:Some(size),output_path:Some(output_path),completed_at:Some(Some(unix_timestamp())),speed_bps:Some(0),eta_seconds:Some(0),error:Some(None),..Default::default()})?;
    emit(&state,&app,&job.id);Ok(())
}

fn update_progress_from_line(
    state:&AppState,
    app:&AppHandle,
    id:&str,
    line:&str,
    fallback_progress:&Regex,
    fallback_speed:&Regex,
    last_emit:&mut Instant,
)->Result<bool>{
    let mut parsed:Option<(f64,i64,i64,i64,i64)>=None;
    if let Some(raw)=line.strip_prefix("OMNIGET_PROGRESS:"){
        let parts=raw.split('|').collect::<Vec<_>>();
        if parts.len()>=6{
            let downloaded=parse_numeric(parts[0]);
            let total_direct=parse_numeric(parts[1]);
            let total_est=parse_numeric(parts[2]);
            let total=if total_direct>0{total_direct}else{total_est};
            let speed=parse_numeric(parts[3]);
            let eta=parse_numeric(parts[4]);
            let percent=parts[5].trim().trim_end_matches('%').trim().parse::<f64>().ok()
                .or_else(|| if total>0{Some(downloaded as f64*100.0/total as f64)}else{None})
                .unwrap_or(0.0);
            parsed=Some((percent,downloaded,total,speed,eta));
        }
    }else if let Some(cap)=fallback_progress.captures(line){
        let progress=cap.get(1).and_then(|m|m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
        let speed=fallback_speed.captures(line).and_then(|c|parse_speed(c.get(1)?.as_str(),c.get(2)?.as_str())).unwrap_or(0);
        parsed=Some((progress,0,0,speed,0));
    }
    let Some((progress,downloaded,total,speed,eta))=parsed else{return Ok(false)};
    if last_emit.elapsed()>=Duration::from_millis(200){
        state.db.update_job(id,&JobPatch{
            status:Some("downloading".into()),
            progress:Some(progress.clamp(0.0,99.9)),
            downloaded_bytes:(downloaded>0).then_some(downloaded),
            total_bytes:(total>0).then_some(total),
            speed_bps:Some(speed),
            eta_seconds:Some(eta),
            ..Default::default()
        })?;
        emit(state,app,id);
        *last_emit=Instant::now();
    }
    Ok(true)
}

fn parse_numeric(raw:&str)->i64{
    let trimmed=raw.trim();
    if trimmed.is_empty()||trimmed.eq_ignore_ascii_case("NA")||trimmed.eq_ignore_ascii_case("none"){return 0;}
    trimmed.parse::<f64>().ok().map(|n|n.max(0.0) as i64).unwrap_or(0)
}

fn parse_speed(raw:&str,unit:&str)->Option<i64>{
    let n=raw.parse::<f64>().ok()?;let mult=match unit{"KiB"|"KB"=>1024.0,"MiB"|"MB"=>1024.0*1024.0,"GiB"|"GB"=>1024.0*1024.0*1024.0,_=>1.0};Some((n*mult) as i64)
}
fn emit(state:&AppState,app:&AppHandle,id:&str){if let Ok(Some(j))=state.db.get_job(id){let _=app.emit("job-update",j);}}

pub fn metadata(format:&str,audio_only:bool,audio_format:&str,subtitles:bool,sponsorblock:bool,cookie_source:Option<&str>)->Value{
    json!({"format":format,"audio_only":audio_only,"audio_format":audio_format,"subtitles":subtitles,"sponsorblock":sponsorblock,"cookie_source":cookie_source})
}
