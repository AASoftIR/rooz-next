use crate::{
    models::{AppSettings, Job, JobPatch},
    state::AppState,
};
use anyhow::{anyhow, Context, Result};
use crate::clock::unix_timestamp;
use futures_util::StreamExt;
use reqwest::{
    header::{
        ACCEPT_ENCODING, ACCEPT_RANGES, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE,
        CONTENT_TYPE, ETAG, LAST_MODIFIED, RANGE, IF_RANGE,
    },
    Client, Response, StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::OpenOptions,
    os::unix::fs::FileExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use url::Url;

const PROBE_TIMEOUT: Duration = Duration::from_secs(12);
const HEADER_TIMEOUT: Duration = Duration::from_secs(25);
const BODY_IDLE_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone)]
struct Probe {
    size: Option<u64>,
    ranges: bool,
    filename: Option<String>,
    etag: Option<String>,
    last_modified: Option<String>,
    content_type: Option<String>,
    final_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ResumeManifest {
    url: String,
    size: u64,
    chunk_size: u64,
    etag: Option<String>,
    last_modified: Option<String>,
    complete_chunks: HashSet<usize>,
}

pub async fn run_http_job(
    state: AppState,
    app: AppHandle,
    job: Job,
    cancel: CancellationToken,
) -> Result<()> {
    let settings = state.settings.read().clone();
    ensure_proxy_reachable(&settings).await?;
    let client = build_client(&settings.proxy_url, settings.proxy_enabled)?;
    let headers = job
        .metadata
        .get("headers")
        .cloned()
        .unwrap_or(Value::Null);
    let urls = candidate_urls(&job);
    let mut failures = Vec::new();

    for (index, url) in urls.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(anyhow!("cancelled"));
        }
        match run_one_source(
            &state,
            &app,
            &client,
            &job,
            &settings,
            url,
            &headers,
            cancel.clone(),
        )
        .await
        {
            Ok(()) => return Ok(()),
            Err(err) => {
                let label = if index == 0 { "primary" } else { "mirror" };
                failures.push(format!("{label} {}: {}", index + 1, decorate_network_error(&err.to_string(), &settings)));
            }
        }
    }

    Err(anyhow!(
        "All {} download source(s) failed.\n{}",
        urls.len(),
        failures.join("\n---\n")
    ))
}

async fn run_one_source(
    state: &AppState,
    app: &AppHandle,
    client: &Client,
    job: &Job,
    settings: &AppSettings,
    requested_url: &str,
    headers: &Value,
    cancel: CancellationToken,
) -> Result<()> {
    let probe = probe(client, requested_url, headers).await?;
    let output = resolve_output_path(job, settings, &probe, requested_url).await?;
    if let Some(parent) = output.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let title = probe.filename.clone().unwrap_or_else(|| {
        output
            .file_name()
            .and_then(|x| x.to_str())
            .unwrap_or("download")
            .to_string()
    });
    state.db.update_job(
        &job.id,
        &JobPatch {
            title: Some(title),
            output_path: Some(output.to_string_lossy().to_string()),
            total_bytes: probe.size.map(|x| x as i64),
            status: Some("downloading".into()),
            error: Some(None),
            ..Default::default()
        },
    )?;
    emit_job(state, app, &job.id);

    let effective_url = if probe.final_url.is_empty() {
        requested_url
    } else {
        &probe.final_url
    };

    match (probe.size, probe.ranges) {
        (Some(size), true) if size > 0 => {
            let first = segmented_download(
                state,
                app,
                client,
                &job.id,
                effective_url,
                headers,
                &output,
                size,
                probe.clone(),
                cancel.clone(),
                None,
            )
            .await;
            match first {
                Ok(()) => Ok(()),
                Err(err)
                    if err.to_string().contains("RANGE_UNSUPPORTED") && !cancel.is_cancelled() =>
                {
                    cleanup_partial_files(&output).await;
                    state.db.update_job(
                        &job.id,
                        &JobPatch {
                            progress: Some(0.0),
                            downloaded_bytes: Some(0),
                            speed_bps: Some(0),
                            eta_seconds: Some(0),
                            ..Default::default()
                        },
                    )?;
                    stream_download(
                        state,
                        app,
                        client,
                        &job.id,
                        effective_url,
                        headers,
                        &output,
                        probe.size,
                        cancel,
                    )
                    .await
                }
                Err(err) if is_concurrency_pressure(&err.to_string()) && !cancel.is_cancelled() => {
                    state.db.update_job(
                        &job.id,
                        &JobPatch {
                            error: Some(Some("Server throttled parallel ranges; retrying with 2 connections…".into())),
                            speed_bps: Some(0),
                            ..Default::default()
                        },
                    )?;
                    emit_job(state, app, &job.id);
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    segmented_download(
                        state,
                        app,
                        client,
                        &job.id,
                        effective_url,
                        headers,
                        &output,
                        size,
                        probe.clone(),
                        cancel,
                        Some(2),
                    )
                    .await
                }
                Err(err) => Err(err),
            }
        }
        _ => {
            stream_download(
                state,
                app,
                client,
                &job.id,
                effective_url,
                headers,
                &output,
                probe.size,
                cancel,
            )
            .await
        }
    }
}

fn candidate_urls(job: &Job) -> Vec<String> {
    let mut out = vec![job.source_url.clone()];
    if let Some(mirrors) = job.metadata.get("mirrors").and_then(Value::as_array) {
        for value in mirrors {
            let Some(raw) = value.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            if Url::parse(raw)
                .ok()
                .is_some_and(|u| matches!(u.scheme(), "http" | "https"))
                && !out.iter().any(|x| x == raw)
            {
                out.push(raw.to_string());
            }
        }
    }
    out
}

async fn resolve_output_path(
    job: &Job,
    settings: &AppSettings,
    probe: &Probe,
    raw_url: &str,
) -> Result<PathBuf> {
    let mut output = PathBuf::from(&job.output_path);
    let marked_dir = job
        .metadata
        .get("output_is_dir")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let known_dir = output == PathBuf::from(&settings.download_dir)
        || settings.categories.iter().any(|rule| {
            output == Path::new(&settings.download_dir).join(&rule.subdir)
        });
    let should_be_dir = marked_dir
        || output.is_dir()
        || job.output_path.ends_with('/')
        || job.output_path.ends_with(std::path::MAIN_SEPARATOR)
        || (!output.exists() && known_dir);

    if should_be_dir {
        tokio::fs::create_dir_all(&output).await?;
        let name = job
            .metadata
            .get("requested_filename")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| probe.filename.clone())
            .unwrap_or_else(|| filename_from_url(raw_url));
        output.push(safe_filename(&name));
    }
    Ok(output)
}

/// Fail fast for the most common local-proxy mistake instead of letting every
/// HTTP/YouTube request spend many seconds timing out.  System/TUN VPNs do not
/// use this path; it is only for an explicitly configured loopback proxy.
pub async fn ensure_proxy_reachable(settings: &AppSettings) -> Result<()> {
    if !settings.proxy_enabled { return Ok(()); }
    if settings.proxy_url.trim().is_empty() { return Err(anyhow!("Explicit proxy is enabled but no URL is configured")); }
    let parsed = Url::parse(settings.proxy_url.trim())
        .context("Invalid explicit proxy URL")?;
    let Some(host) = parsed.host_str() else { return Err(anyhow!("Explicit proxy requires a host")); };
    let loopback = matches!(host, "127.0.0.1" | "localhost" | "::1");
    if !loopback {
        return Ok(());
    }
    let port = parsed.port().or_else(|| match parsed.scheme() {
        "http" => Some(80),
        "https" => Some(443),
        "socks" | "socks5" | "socks5h" => Some(1080),
        _ => None,
    }).ok_or_else(|| anyhow!("Explicit proxy URL is missing a port: {}", settings.proxy_url))?;
    let address = if host == "::1" { format!("[::1]:{port}") } else { format!("{host}:{port}") };
    match tokio::time::timeout(Duration::from_millis(900), tokio::net::TcpStream::connect(&address)).await {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(err)) => Err(anyhow!(
            "Explicit proxy {} is enabled but nothing usable is listening at {} ({err}). Disable the explicit proxy when using a normal system/TUN VPN, or start the local proxy first.",
            settings.proxy_url, address
        )),
        Err(_) => Err(anyhow!(
            "Explicit proxy {} is enabled but {} did not accept a connection within 900 ms. Disable it if you use a normal system/TUN VPN.",
            settings.proxy_url, address
        )),
    }
}

fn build_client(proxy_url: &str, enabled: bool) -> Result<Client> {
    let mut builder = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        // Do not set a total request timeout here. Large downloads routinely take
        // longer than a few minutes; body stalls are handled with an idle timeout
        // while reading individual chunks instead.
        .pool_max_idle_per_host(32)
        .tcp_keepalive(Duration::from_secs(30))
        .tcp_nodelay(true)
        .redirect(reqwest::redirect::Policy::limited(15))
        .default_headers({
            let mut h = reqwest::header::HeaderMap::new();
            h.insert(
                ACCEPT_ENCODING,
                reqwest::header::HeaderValue::from_static("identity"),
            );
            h
        })
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 OmniGet/0.14.0");
    if enabled && !proxy_url.trim().is_empty() {
        builder = builder.proxy(reqwest::Proxy::all(proxy_url.trim())?);
    } else {
        builder = builder.no_proxy();
    }
    Ok(builder.build()?)
}

async fn probe(client: &Client, url: &str, extra: &Value) -> Result<Probe> {
    let mut head = client.head(url);
    head = apply_headers(head, extra);
    if let Ok(Ok(resp)) = tokio::time::timeout(PROBE_TIMEOUT, head.send()).await {
        if resp.status().is_success() {
            let h = resp.headers();
            let size = h
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok());
            let ranges = h
                .get(ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_ascii_lowercase().contains("bytes"))
                .unwrap_or(false);
            let filename = h
                .get(CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok())
                .and_then(content_disposition_filename);
            if size.is_some() && ranges {
                return Ok(Probe {
                    size,
                    ranges,
                    filename,
                    etag: header_string(h, ETAG),
                    last_modified: header_string(h, LAST_MODIFIED),
                    content_type: header_string(h, CONTENT_TYPE),
                    final_url: resp.url().to_string(),
                });
            }
        }
    }

    let mut req = client.get(url).header(RANGE, "bytes=0-0");
    req = apply_headers(req, extra);
    let resp = tokio::time::timeout(PROBE_TIMEOUT, req.send())
        .await
        .map_err(|_| anyhow!("probe timed out while waiting for response headers"))?
        .context("failed to probe download URL")?;
    if !(resp.status().is_success() || resp.status() == StatusCode::PARTIAL_CONTENT) {
        return Err(response_error("probe", resp).await);
    }
    let final_url = resp.url().to_string();
    let h = resp.headers();
    let size = h
        .get(CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split('/').nth(1))
        .and_then(|s| s.parse::<u64>().ok())
        .or_else(|| {
            h.get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
        });
    let ranges = resp.status() == StatusCode::PARTIAL_CONTENT
        || h
            .get(ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_ascii_lowercase().contains("bytes"))
            .unwrap_or(false);
    let filename = h
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(content_disposition_filename);
    Ok(Probe {
        size,
        ranges,
        filename,
        etag: header_string(h, ETAG),
        last_modified: header_string(h, LAST_MODIFIED),
        content_type: header_string(h, CONTENT_TYPE),
        final_url,
    })
}

fn apply_headers(mut req: reqwest::RequestBuilder, extra: &Value) -> reqwest::RequestBuilder {
    if let Some(map) = extra.as_object() {
        for (k, v) in map {
            if ["range", "if-range", "accept-encoding", "content-length", "host"].contains(&k.to_ascii_lowercase().as_str()) { continue; }
            if let Some(s) = v.as_str() {
                if let (Ok(name), Ok(value)) = (
                    reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                    reqwest::header::HeaderValue::from_str(s),
                ) {
                    req = req.header(name, value);
                }
            }
        }
    }
    req
}

async fn segmented_download(
    state: &AppState,
    app: &AppHandle,
    client: &Client,
    job_id: &str,
    url: &str,
    headers: &Value,
    output: &Path,
    size: u64,
    probe: Probe,
    cancel: CancellationToken,
    connection_cap: Option<usize>,
) -> Result<()> {
    let settings = state.settings.read().clone();
    let chunk_size = settings.http_chunk_mib.clamp(1, 32) * 1024 * 1024;
    let total_chunks = usize::try_from(size.div_ceil(chunk_size)).context("too many download chunks")?;
    if total_chunks > 1_000_000 { return Err(anyhow!("File exceeds the supported range count; increase chunk size")); }
    let connections = smart_connection_count(settings.http_connections, size, total_chunks)
        .min(connection_cap.unwrap_or(usize::MAX).max(1));
    let total_limit_bps = bandwidth_limit_bps(&settings);
    let worker_limit_bps = if total_limit_bps > 0 {
        (total_limit_bps / connections.max(1) as u64).max(1)
    } else {
        0
    };
    let (part, manifest_path) = partial_paths(output);

    let mut manifest = load_manifest(&manifest_path).unwrap_or(ResumeManifest {
        url: url.to_string(),
        size,
        chunk_size,
        etag: probe.etag.clone(),
        last_modified: probe.last_modified.clone(),
        complete_chunks: HashSet::new(),
    });
    if manifest.url != url
        || manifest.size != size
        || manifest.chunk_size != chunk_size
        || manifest.etag != probe.etag
        || manifest.last_modified != probe.last_modified
        || range_validator(&probe).is_none()
    {
        manifest.complete_chunks.clear();
        let _ = tokio::fs::remove_file(&part).await;
    }
    let part_is_valid = std::fs::metadata(&part)
        .map(|m| m.len() == size)
        .unwrap_or(false);
    if !part_is_valid {
        manifest.complete_chunks.clear();
    }

    manifest.complete_chunks.retain(|idx| *idx < total_chunks);
    manifest.url = url.to_string();
    manifest.size = size;
    manifest.chunk_size = chunk_size;
    manifest.etag = probe.etag.clone();
    manifest.last_modified = probe.last_modified.clone();
    save_manifest(&manifest_path, &manifest).await?;
    let validator = range_validator(&probe);
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&part)?;
    file.set_len(size)?;
    let file = Arc::new(file);
    let complete = Arc::new(Mutex::new(manifest.complete_chunks.clone()));
    let downloaded_initial: u64 = manifest
        .complete_chunks
        .iter()
        .map(|idx| {
            let start = *idx as u64 * chunk_size;
            let end = (start + chunk_size).min(size);
            end.saturating_sub(start)
        })
        .sum();
    let downloaded = Arc::new(AtomicU64::new(downloaded_initial));
    let next = Arc::new(AtomicUsize::new(0));
    let error_slot: Arc<Mutex<Option<anyhow::Error>>> = Arc::new(Mutex::new(None));
    let abort = CancellationToken::new();
    let start_clock = Instant::now();

    state.db.update_job(
        job_id,
        &JobPatch {
            downloaded_bytes: Some(downloaded_initial as i64),
            total_bytes: Some(size as i64),
            ..Default::default()
        },
    )?;

    let mut tasks = Vec::with_capacity(connections);
    for _ in 0..connections {
        let client = client.clone();
        let url = url.to_string();
        let headers = headers.clone();
        let file = file.clone();
        let complete = complete.clone();
        let downloaded = downloaded.clone();
        let next = next.clone();
        let cancel = cancel.clone();
        let abort_worker = abort.clone();
        let error_slot = error_slot.clone();
        let validator = validator.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                if cancel.is_cancelled() || abort_worker.is_cancelled() {
                    return;
                }
                let idx = next.fetch_add(1, Ordering::SeqCst);
                if idx >= total_chunks {
                    return;
                }
                if complete.lock().await.contains(&idx) {
                    continue;
                }
                let start = idx as u64 * chunk_size;
                let end = (start + chunk_size - 1).min(size - 1);
                match fetch_range_into_file(
                    &client,
                    &url,
                    &headers,
                    file.clone(),
                    start,
                    end,
                    size,
                    validator.as_deref(),
                    downloaded.clone(),
                    &cancel,
                    &abort_worker,
                    worker_limit_bps,
                )
                .await
                {
                    Ok(()) => {
                        complete.lock().await.insert(idx);
                    }
                    Err(e) => {
                        let is_cancel = e.to_string().eq_ignore_ascii_case("cancelled");
                        let mut slot = error_slot.lock().await;
                        if slot.is_none() && !is_cancel {
                            *slot = Some(e);
                        }
                        drop(slot);
                        abort_worker.cancel();
                        return;
                    }
                }
            }
        }));
    }

    let state2 = state.clone();
    let app2 = app.clone();
    let id2 = job_id.to_string();
    let downloaded2 = downloaded.clone();
    let cancel2 = cancel.clone();
    let abort2 = abort.clone();
    let complete2 = complete.clone();
    let manifest_path2 = manifest_path.clone();
    let url2 = url.to_string();
    let etag = probe.etag.clone();
    let last_modified = probe.last_modified.clone();
    let progress_task = tokio::spawn(async move {
        let mut last_bytes = downloaded2.load(Ordering::Relaxed);
        let mut last_time = Instant::now();
        let mut last_manifest = Instant::now() - Duration::from_secs(5);
        let mut smooth_speed = 0.0f64;
        let mut saved_complete = HashSet::new();
        loop {
            tokio::select! { _ = abort2.cancelled() => break, _ = cancel2.cancelled() => break, _ = tokio::time::sleep(Duration::from_millis(500)) => {} }
            let now_bytes = downloaded2.load(Ordering::Relaxed).min(size);
            let elapsed = last_time.elapsed().as_secs_f64().max(0.001);
            let instantaneous = now_bytes.saturating_sub(last_bytes) as f64 / elapsed;
            smooth_speed = if smooth_speed == 0.0 { instantaneous } else { 0.28 * instantaneous + 0.72 * smooth_speed };
            let speed = smooth_speed as i64;
            let progress = if size > 0 {
                now_bytes as f64 * 100.0 / size as f64
            } else {
                0.0
            };
            let eta = if speed > 0 {
                ((size.saturating_sub(now_bytes)) as f64 / speed as f64) as i64
            } else {
                0
            };
            let _ = state2.db.update_job(
                &id2,
                &JobPatch {
                    progress: Some(progress.min(100.0)),
                    downloaded_bytes: Some(now_bytes as i64),
                    total_bytes: Some(size as i64),
                    speed_bps: Some(speed),
                    eta_seconds: Some(eta),
                    ..Default::default()
                },
            );
            emit_job(&state2, &app2, &id2);
            if last_manifest.elapsed() >= Duration::from_secs(2) {
                let current_complete = complete2.lock().await.clone();
                let manifest = ResumeManifest {
                    url: url2.clone(),
                    size,
                    chunk_size,
                    etag: etag.clone(),
                    last_modified: last_modified.clone(),
                    complete_chunks: current_complete,
                };
                if manifest.complete_chunks != saved_complete {
                    if save_manifest(&manifest_path2, &manifest).await.is_ok() { saved_complete = manifest.complete_chunks; }
                }
                last_manifest = Instant::now();
            }
            last_bytes = now_bytes;
            last_time = Instant::now();
            if cancel2.is_cancelled()
                || abort2.is_cancelled()
                || now_bytes >= size
            {
                break;
            }
        }
    });

    for task in tasks {
        if let Err(e) = task.await {
            abort.cancel();
            let mut slot = error_slot.lock().await;
            if slot.is_none() { *slot = Some(anyhow!("range worker failed: {e}")); }
        }
    }
    // Wake the progress task even if a worker panicked or the counter stalled.
    abort.cancel();
    let _ = progress_task.await;
    // Save the final set after workers stop, including chunks completed since the
    // last periodic checkpoint. Never publish incomplete files.
    let final_complete = complete.lock().await.clone();
    let sync_file = file.clone();
    tokio::task::spawn_blocking(move || sync_file.sync_data()).await??;
    let checkpoint = ResumeManifest { url: url.to_string(), size, chunk_size,
        etag: probe.etag.clone(), last_modified: probe.last_modified.clone(),
        complete_chunks: final_complete.clone() };
    save_manifest(&manifest_path, &checkpoint).await?;

    if let Some(err) = error_slot.lock().await.take() {
        return Err(err);
    }
    if cancel.is_cancelled() && downloaded.load(Ordering::Relaxed) < size {
        return Err(anyhow!("cancelled"));
    }
    let completed = complete.lock().await.len();
    if completed != total_chunks {
        return Err(anyhow!(
            "download stopped with {completed}/{total_chunks} chunks complete"
        ));
    }

    if tokio::fs::rename(&part, output).await.is_err() {
        async_copy_replace(&part, output).await?;
    }
    let _ = tokio::fs::remove_file(&manifest_path).await;
    let elapsed = start_clock.elapsed().as_secs_f64().max(0.001);
    let avg = (size.saturating_sub(downloaded_initial) as f64 / elapsed) as i64;
    state.db.update_job(
        job_id,
        &JobPatch {
            status: Some("completed".into()),
            progress: Some(100.0),
            downloaded_bytes: Some(size as i64),
            total_bytes: Some(size as i64),
            speed_bps: Some(avg),
            eta_seconds: Some(0),
            completed_at: Some(Some(unix_timestamp())),
            error: Some(None),
            ..Default::default()
        },
    )?;
    emit_job(state, app, job_id);
    Ok(())
}

async fn stream_download(
    state: &AppState,
    app: &AppHandle,
    client: &Client,
    job_id: &str,
    url: &str,
    headers: &Value,
    output: &Path,
    size: Option<u64>,
    cancel: CancellationToken,
) -> Result<()> {
    let mut last_error = String::new();
    for attempt in 1..=3 {
        if cancel.is_cancelled() {
            return Err(anyhow!("cancelled"));
        }
        match stream_download_once(
            state, app, client, job_id, url, headers, output, size, cancel.clone(),
        ).await {
            Ok(()) => return Ok(()),
            Err(err) => {
                let message = err.to_string();
                last_error = message.clone();
                if attempt >= 3 || !is_retryable_stream_error(&message) || cancel.is_cancelled() {
                    return Err(err);
                }
                let (part, _) = partial_paths(output);
                let _ = tokio::fs::remove_file(part).await;
                state.db.update_job(
                    job_id,
                    &JobPatch {
                        status: Some("downloading".into()),
                        progress: Some(0.0),
                        downloaded_bytes: Some(0),
                        speed_bps: Some(0),
                        eta_seconds: Some(0),
                        error: Some(Some(format!(
                            "Transient stream failure ({attempt}/3): {message}\nRestarting the stream automatically…"
                        ))),
                        ..Default::default()
                    },
                )?;
                emit_job(state, app, job_id);
                tokio::time::sleep(Duration::from_secs(attempt as u64)).await;
            }
        }
    }
    Err(anyhow!("stream retries exhausted: {last_error}"))
}

fn is_retryable_stream_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("timed out")
        || lower.contains("stalled")
        || lower.contains("connection reset")
        || lower.contains("connection closed")
        || lower.contains("unexpected eof")
        || lower.contains("request error")
        || lower.contains("body")
        || lower.contains("http 429")
        || lower.contains("http 5")
}

async fn stream_download_once(
    state: &AppState,
    app: &AppHandle,
    client: &Client,
    job_id: &str,
    url: &str,
    headers: &Value,
    output: &Path,
    size: Option<u64>,
    cancel: CancellationToken,
) -> Result<()> {
    let settings = state.settings.read().clone();
    let limit_bps = bandwidth_limit_bps(&settings);
    let throttle_started = Instant::now();
    let (part, _) = partial_paths(output);
    let mut req = client.get(url);
    req = apply_headers(req, headers);
    let resp = tokio::select! {
        _ = cancel.cancelled() => return Err(anyhow!("cancelled")),
        r = tokio::time::timeout(HEADER_TIMEOUT, req.send()) => r,
    }.map_err(|_| anyhow!("download timed out while waiting for response headers"))??;
    if resp.status() != StatusCode::OK {
        return Err(response_error("download", resp).await);
    }
    let total = size.or_else(|| resp.content_length()).unwrap_or(0);
    let mut stream = resp.bytes_stream();
    let mut file = tokio::io::BufWriter::with_capacity(512 * 1024, tokio::fs::File::create(&part).await?);
    use tokio::io::AsyncWriteExt;
    let mut downloaded = 0u64;
    let mut last_bytes = 0u64;
    let mut last = Instant::now();
    while let Some(chunk) = tokio::select! {
        _ = cancel.cancelled() => return Err(anyhow!("cancelled")),
        r = next_chunk(&mut stream, "download body") => r,
    }? {
        if cancel.is_cancelled() {
            return Err(anyhow!("cancelled"));
        }
        file.write_all(&chunk).await?;
        downloaded += chunk.len() as u64;
        throttle(downloaded, throttle_started, limit_bps).await;
        if last.elapsed() >= Duration::from_millis(500) {
            let dt = last.elapsed().as_secs_f64().max(0.001);
            let speed = ((downloaded - last_bytes) as f64 / dt) as i64;
            let progress = if total > 0 {
                downloaded as f64 * 100.0 / total as f64
            } else {
                0.0
            };
            let eta = if total > downloaded && speed > 0 {
                ((total - downloaded) as f64 / speed as f64) as i64
            } else {
                0
            };
            state.db.update_job(
                job_id,
                &JobPatch {
                    progress: Some(progress),
                    downloaded_bytes: Some(downloaded as i64),
                    total_bytes: Some(total as i64),
                    speed_bps: Some(speed),
                    eta_seconds: Some(eta),
                    ..Default::default()
                },
            )?;
            emit_job(state, app, job_id);
            last = Instant::now();
            last_bytes = downloaded;
        }
    }
    file.flush().await?;
    if total > 0 && downloaded != total { return Err(anyhow!("Incomplete stream: {downloaded}/{total} bytes")); }
    file.get_ref().sync_data().await?;
    drop(file);
    if tokio::fs::rename(&part, output).await.is_err() {
        async_copy_replace(&part, output).await?;
    }
    state.db.update_job(
        job_id,
        &JobPatch {
            status: Some("completed".into()),
            progress: Some(100.0),
            downloaded_bytes: Some(downloaded as i64),
            total_bytes: Some(if total > 0 { total } else { downloaded } as i64),
            speed_bps: Some(0),
            eta_seconds: Some(0),
            completed_at: Some(Some(unix_timestamp())),
            error: Some(None),
            ..Default::default()
        },
    )?;
    emit_job(state, app, job_id);
    Ok(())
}

async fn fetch_range_into_file(
    client: &Client,
    url: &str,
    headers: &Value,
    file: Arc<std::fs::File>,
    start: u64,
    end: u64,
    total_size: u64,
    validator: Option<&str>,
    downloaded: Arc<AtomicU64>,
    cancel: &CancellationToken,
    abort: &CancellationToken,
    limit_bps: u64,
) -> Result<()> {
    let expected = end - start + 1;
    let mut delay = 400u64;
    let mut last_error = String::new();

    for attempt in 0..5 {
        if cancel.is_cancelled() || abort.is_cancelled() {
            return Err(anyhow!("cancelled"));
        }
        let mut req = client
            .get(url)
            .header(RANGE, format!("bytes={start}-{end}"));
        req = apply_headers(req, headers);
        if let Some(v) = validator { req = req.header(IF_RANGE, v); }
        let response = tokio::select! {
            _ = cancel.cancelled() => return Err(anyhow!("cancelled")),
            _ = abort.cancelled() => return Err(anyhow!("cancelled")),
            result = tokio::time::timeout(HEADER_TIMEOUT, req.send()) => result,
        };
        let resp = match response {
            Ok(Ok(resp)) => resp,
            Ok(Err(err)) => {
                last_error = format!("range request failed: {err}");
                if attempt == 4 {
                    return Err(anyhow!(last_error));
                }
                tokio::time::sleep(Duration::from_millis(delay)).await;
                delay = (delay * 2).min(6000);
                continue;
            }
            Err(_) => {
                last_error = "range request timed out while waiting for response headers".into();
                if attempt == 4 {
                    return Err(anyhow!(last_error));
                }
                tokio::time::sleep(Duration::from_millis(delay)).await;
                delay = (delay * 2).min(6000);
                continue;
            }
        };

        if resp.status() == StatusCode::OK {
            return Err(anyhow!(
                "RANGE_UNSUPPORTED: server ignored byte range {start}-{end}; falling back to single-stream mode"
            ));
        }
        if resp.status() != StatusCode::PARTIAL_CONTENT {
            if resp.status() == StatusCode::TOO_MANY_REQUESTS || resp.status().is_server_error() {
                last_error = response_error("range request", resp).await.to_string();
                if attempt < 4 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    delay = (delay * 2).min(6000);
                    continue;
                }
                return Err(anyhow!(last_error));
            }
            return Err(response_error("range request", resp).await);
        }
        let expected_range = format!("bytes {start}-{end}/{total_size}");
        let content_range_ok = resp
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v == expected_range.as_str())
            .unwrap_or(false);
        if !content_range_ok {
            return Err(anyhow!(
                "RANGE_UNSUPPORTED: server returned 206 but an unexpected Content-Range for {start}-{end}; falling back to single-stream mode"
            ));
        }

        let mut stream = resp.bytes_stream();
        let started = Instant::now();
        let mut written_this_attempt = 0u64;
        let mut offset = start;
        let mut failed = None;
        loop {
            if cancel.is_cancelled() || abort.is_cancelled() {
                if written_this_attempt > 0 {
                    downloaded.fetch_sub(written_this_attempt, Ordering::Relaxed);
                }
                return Err(anyhow!("cancelled"));
            }
            let next_chunk = tokio::select! {
                _ = cancel.cancelled() => { downloaded.fetch_sub(written_this_attempt, Ordering::Relaxed); return Err(anyhow!("cancelled")); },
                _ = abort.cancelled() => { downloaded.fetch_sub(written_this_attempt, Ordering::Relaxed); return Err(anyhow!("cancelled")); },
                result = tokio::time::timeout(BODY_IDLE_TIMEOUT, stream.next()) => result,
            };
            match next_chunk {
                Ok(Some(Ok(chunk))) => {
                    let remaining = expected.saturating_sub(written_this_attempt);
                    if chunk.len() as u64 > remaining {
                        failed = Some(anyhow!(
                            "range {start}-{end} returned more data than requested"
                        ));
                        break;
                    }
                    if let Err(err) = file.write_all_at(&chunk, offset) {
                        failed = Some(err.into());
                        break;
                    }
                    offset += chunk.len() as u64;
                    written_this_attempt += chunk.len() as u64;
                    downloaded.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                    throttle(written_this_attempt, started, limit_bps).await;
                }
                Ok(Some(Err(err))) => {
                    failed = Some(err.into());
                    break;
                }
                Ok(None) => break,
                Err(_) => {
                    failed = Some(anyhow!(
                        "range {start}-{end} stalled for {} seconds",
                        BODY_IDLE_TIMEOUT.as_secs()
                    ));
                    break;
                }
            }
        }

        if written_this_attempt == expected && failed.is_none() {
            return Ok(());
        }
        if written_this_attempt > 0 {
            downloaded.fetch_sub(written_this_attempt, Ordering::Relaxed);
        }
        last_error = failed
            .map(|e| e.to_string())
            .unwrap_or_else(|| {
                format!(
                    "range {start}-{end} ended early: received {written_this_attempt}/{expected} bytes"
                )
            });
        if attempt == 4 {
            return Err(anyhow!(last_error));
        }
        tokio::time::sleep(Duration::from_millis(delay)).await;
        delay = (delay * 2).min(6000);
    }
    Err(anyhow!("range retries exhausted: {last_error}"))
}

async fn next_chunk<S>(stream: &mut S, label: &str) -> Result<Option<bytes::Bytes>>
where
    S: futures_util::Stream<Item = reqwest::Result<bytes::Bytes>> + Unpin,
{
    match tokio::time::timeout(BODY_IDLE_TIMEOUT, stream.next()).await {
        Ok(Some(Ok(chunk))) => Ok(Some(chunk)),
        Ok(Some(Err(err))) => Err(err.into()),
        Ok(None) => Ok(None),
        Err(_) => Err(anyhow!(
            "{label} stalled for {} seconds without receiving data",
            BODY_IDLE_TIMEOUT.as_secs()
        )),
    }
}

async fn response_error(stage: &str, resp: Response) -> anyhow::Error {
    let status = resp.status();
    let url = resp.url().to_string();
    let hint = match status {
        StatusCode::UNAUTHORIZED => "Authentication is required. If this came from a browser, recapture it so cookies/referrer are included.",
        StatusCode::FORBIDDEN => "The server refused this request. The link may be temporary, require browser cookies/referrer, or block non-browser clients.",
        StatusCode::NOT_FOUND => "The file URL is no longer valid or has expired.",
        StatusCode::TOO_MANY_REQUESTS => "The server is rate-limiting downloads. Retry later or reduce connections per file.",
        StatusCode::RANGE_NOT_SATISFIABLE => "The server rejected the requested byte range; the remote file may have changed.",
        _ if status.is_server_error() => "The remote server returned a temporary server error.",
        _ => "The remote server rejected the download request.",
    };
    // Error responses can be arbitrarily large; only inspect one bounded prefix.
    let mut body_stream = resp.bytes_stream();
    let snippet = match tokio::time::timeout(Duration::from_secs(2), body_stream.next()).await {
        Ok(Some(Ok(bytes))) => compact_body(&String::from_utf8_lossy(&bytes[..bytes.len().min(2048)])),
        _ => String::new(),
    };
    if snippet.is_empty() {
        anyhow!("{stage}: HTTP {status} from {url}. {hint}")
    } else {
        anyhow!("{stage}: HTTP {status} from {url}. {hint}\nServer response: {snippet}")
    }
}

fn compact_body(body: &str) -> String {
    let one = body
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    one.chars().take(420).collect()
}

fn decorate_network_error(message: &str, settings: &AppSettings) -> String {
    let lower = message.to_ascii_lowercase();
    if settings.proxy_enabled && !settings.proxy_url.trim().is_empty() {
        if lower.contains("connection refused") || lower.contains("connect error") || lower.contains("proxy") {
            return format!(
                "Explicit proxy could not carry this download. Check Settings → Network or disable the explicit proxy if you use a normal system/TUN VPN.\n{message}",
            );
        }
    }
    message.to_string()
}

fn is_concurrency_pressure(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("http 429")
        || lower.contains("too many requests")
        || lower.contains("http 503")
        || lower.contains("service unavailable")
        || lower.contains("rate-limit")
        || lower.contains("rate limit")
}

fn range_validator(probe: &Probe) -> Option<String> {
    probe.etag.as_ref().filter(|v| v.starts_with('"') && v.ends_with('"')).cloned()
        .or_else(|| probe.last_modified.clone())
}

fn smart_connection_count(configured: usize, size: u64, total_chunks: usize) -> usize {
    let cap = if size < 8 * 1024 * 1024 {
        2
    } else if size < 64 * 1024 * 1024 {
        6
    } else if size < 512 * 1024 * 1024 {
        12
    } else if size < 2 * 1024 * 1024 * 1024 {
        20
    } else {
        32
    };
    configured.clamp(1, 32).min(cap).min(total_chunks.max(1))
}

fn bandwidth_limit_bps(settings: &AppSettings) -> u64 {
    match settings.bandwidth_mode.as_str() {
        "quiet" => 2 * 1024 * 1024,
        "balanced" => 8 * 1024 * 1024,
        "custom" | "limited" => settings.bandwidth_limit_kbps.saturating_mul(1024),
        _ => 0,
    }
}

async fn throttle(bytes: u64, started: Instant, limit_bps: u64) {
    if limit_bps == 0 || bytes == 0 {
        return;
    }
    let expected = Duration::from_secs_f64(bytes as f64 / limit_bps as f64);
    let elapsed = started.elapsed();
    if expected > elapsed {
        tokio::time::sleep((expected - elapsed).min(Duration::from_millis(750))).await;
    }
}

pub async fn diagnose(settings: &AppSettings, url: &str) -> Result<Value> {
    let parsed = Url::parse(url.trim()).context("invalid URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(anyhow!("Only HTTP(S) URLs can be diagnosed"));
    }
    ensure_proxy_reachable(settings).await?;
    let client = build_client(&settings.proxy_url, settings.proxy_enabled)?;
    let started = Instant::now();
    let probe = probe(&client, url.trim(), &Value::Null).await?;
    let suggested = probe
        .size
        .map(|size| smart_connection_count(settings.http_connections, size, usize::MAX))
        .unwrap_or(1);
    Ok(json!({
        "ok": true,
        "requested_url": url.trim(),
        "final_url": probe.final_url,
        "filename": probe.filename.unwrap_or_else(|| filename_from_url(url)),
        "size": probe.size.unwrap_or(0),
        "range_support": probe.ranges,
        "content_type": probe.content_type.unwrap_or_default(),
        "etag": probe.etag,
        "last_modified": probe.last_modified,
        "proxy_enabled": settings.proxy_enabled,
        "proxy_url": if settings.proxy_enabled { settings.proxy_url.clone() } else { String::new() },
        "suggested_connections": suggested,
        "elapsed_ms": started.elapsed().as_millis() as u64,
        "engine": if probe.ranges { "segmented-range" } else { "single-stream" }
    }))
}

/// Bounded network-only sample of the same HTTP client and selected proxy route.
/// No file is written, and a server ignoring Range cannot trigger a full download.
pub async fn benchmark(settings: &AppSettings, raw: &str) -> Result<Value> {
    const SAMPLE: u64 = 4 * 1024 * 1024;
    let url = Url::parse(raw.trim()).context("invalid benchmark URL")?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err(anyhow!("Use a direct HTTP(S) file URL without embedded credentials"));
    }
    ensure_proxy_reachable(settings).await?;
    let initial = build_client(&settings.proxy_url, settings.proxy_enabled)?;
    let info = probe(&initial, url.as_str(), &Value::Null).await?;
    let size = info.size.filter(|v| *v >= SAMPLE).ok_or_else(|| anyhow!("Choose a file of at least 4 MiB with a known size"))?;
    if !info.ranges { return Err(anyhow!("The source does not advertise range support")); }
    let validator = range_validator(&info);
    let mut rounds = Vec::new();
    let mut best = (1usize, 0u64);
    for connections in [1usize, 2, 4, 8] {
        let client = build_client(&settings.proxy_url, settings.proxy_enabled)?;
        let started = Instant::now();
        let range_len = SAMPLE / connections as u64;
        let work = (0..connections).map(|index| {
            let client = &client;
            let url = &info.final_url;
            let validator = validator.as_deref();
            async move {
                let start = index as u64 * range_len;
                let end = start + range_len - 1;
                let mut req = client.get(url.as_str()).header(RANGE, format!("bytes={start}-{end}"));
                if let Some(v) = validator { req = req.header(IF_RANGE, v); }
                let resp = req.send().await?;
                let expected = format!("bytes {start}-{end}/{size}");
                if resp.status() != StatusCode::PARTIAL_CONTENT || resp.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) != Some(expected.as_str()) {
                    return Err(anyhow!("Server did not return the requested range"));
                }
                let mut stream = resp.bytes_stream();
                let mut received = 0u64;
                while let Some(chunk) = stream.next().await {
                    received += chunk?.len() as u64;
                    if received > range_len { return Err(anyhow!("Server exceeded requested sample")); }
                }
                if received != range_len { return Err(anyhow!("Incomplete sample")); }
                Ok::<u64, anyhow::Error>(received)
            }
        });
        match tokio::time::timeout(Duration::from_secs(12), futures_util::future::try_join_all(work)).await {
            Ok(Ok(parts)) => {
                let bytes: u64 = parts.iter().sum();
                let rate = (bytes as f64 / started.elapsed().as_secs_f64().max(0.001)) as u64;
                if rate > best.1 { best = (connections, rate); }
                rounds.push(json!({"connections":connections,"bytes":bytes,"speed_bps":rate,"elapsed_ms":started.elapsed().as_millis() as u64,"ok":true}));
            }
            _ => {
                // Stop escalating after a failed or rate-limited sample.
                rounds.push(json!({"connections":connections,"ok":false,"speed_bps":0,"error":"Range test failed or timed out"}));
                break;
            }
        }
    }
    if best.1 == 0 { return Err(anyhow!("No complete range sample; check the link or selected proxy")); }
    Ok(json!({"rounds":rounds,"best_connections":best.0,"proxy_enabled":settings.proxy_enabled,"sample_bytes":SAMPLE}))
}

fn content_disposition_filename(value: &str) -> Option<String> {
    for part in value.split(';') {
        let p = part.trim();
        if let Some(v) = p.strip_prefix("filename*=") {
            let v = v.trim_matches('"');
            let decoded = v.split("''").nth(1).unwrap_or(v);
            if let Ok(s) = urlencoding::decode(decoded) {
                return Some(s.into_owned());
            }
        }
        if let Some(v) = p.strip_prefix("filename=") {
            return Some(v.trim_matches('"').to_string());
        }
    }
    None
}

fn header_string(
    headers: &reqwest::header::HeaderMap,
    name: reqwest::header::HeaderName,
) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string)
}

fn filename_from_url(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|mut s| s.next_back().map(|x| x.to_string()))
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "download.bin".into())
}

fn safe_filename(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*\0".contains(c) { '_' } else { c })
        .collect();
    let s = s.trim().trim_matches('.');
    if s.is_empty() {
        "download.bin".into()
    } else {
        s.chars().take(220).collect()
    }
}

fn partial_paths(output: &Path) -> (PathBuf, PathBuf) {
    let ext = output
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!("{e}."))
        .unwrap_or_default();
    (
        output.with_extension(format!("{ext}omniget-part")),
        output.with_extension(format!("{ext}omniget-resume.json")),
    )
}

async fn cleanup_partial_files(output: &Path) {
    let (part, manifest) = partial_paths(output);
    let _ = tokio::fs::remove_file(part).await;
    let _ = tokio::fs::remove_file(manifest).await;
}

fn load_manifest(path: &Path) -> Option<ResumeManifest> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

async fn save_manifest(path: &Path, manifest: &ResumeManifest) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    tokio::fs::write(&tmp, serde_json::to_vec(manifest)?).await?;
    tokio::fs::rename(tmp, path).await?;
    Ok(())
}

async fn async_copy_replace(from: &Path, to: &Path) -> Result<()> {
    tokio::fs::copy(from, to).await?;
    tokio::fs::remove_file(from).await?;
    Ok(())
}

fn emit_job(state: &AppState, app: &AppHandle, id: &str) {
    if let Ok(Some(j)) = state.db.get_job(id) {
        let _ = app.emit("job-update", j);
    }
}
