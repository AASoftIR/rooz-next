//! Optional Xray sidecar. OmniGet never implements custom VPN cryptography.
//! A complete Xray JSON outbound configuration is passed to an installed core;
//! its inbound is forcibly replaced by loopback-only SOCKS, never a public listener.
use crate::{state::AppState, tools::resource_tool};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::{fs, fs::OpenOptions, io::Write, path::PathBuf, process::{Child, Command, Stdio}, time::Duration};
use tauri::AppHandle;

pub const LOCAL_PORT: u16 = 10819;
pub const LOCAL_URL: &str = "socks5h://127.0.0.1:10819";

pub struct RunningCore { pub child: Child, pub config_path: PathBuf }
impl Drop for RunningCore {
    fn drop(&mut self) {
        let _ = self.child.kill(); let _ = self.child.wait();
        let _ = fs::remove_file(&self.config_path);
    }
}

fn secure_config_path(state: &AppState) -> Result<PathBuf> {
    let directory = state.data_dir.join("proxy-core");
    fs::create_dir_all(&directory)?;
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    }
    Ok(directory.join(format!("{}.json", uuid::Uuid::new_v4())))
}

pub fn sanitize_config(config: &str) -> Result<String> {
    if config.len() > 256 * 1024 { return Err(anyhow!("Xray JSON is larger than 256 KiB")); }
    let mut value: Value = serde_json::from_str(config).map_err(|_| anyhow!("Invalid Xray JSON configuration"))?;
    let object = value.as_object_mut().ok_or_else(|| anyhow!("Xray config must be a JSON object"))?;
    if object.get("outbounds").and_then(Value::as_array).is_none_or(|out| out.is_empty()) {
        return Err(anyhow!("Xray config needs at least one outbound"));
    }
    // This app exposes a client-side proxy only, not remote management or a reverse bridge.
    for key in ["api", "metrics", "reverse"] {
        if object.contains_key(key) { return Err(anyhow!("Remove server/management section {key} before importing")); }
    }
    object.insert("log".into(), json!({"loglevel":"warning", "access":"none", "error":"none"}));
    // Never honor inbound listeners embedded in an imported, untrusted profile.
    object.insert("inbounds".into(), json!([{"tag":"omniget-in","listen":"127.0.0.1","port":LOCAL_PORT,
        "protocol":"socks","settings":{"auth":"noauth","udp":false}}]));
    // A user's routing rules should still work for other conditions; rules bound
    // to an obsolete inboundTag are not guaranteed to match our local listener.
    serde_json::to_string(&value).map_err(Into::into)
}

pub async fn start(state: &AppState, app: &AppHandle, config: &str, route_downloads: bool) -> Result<Value> {
    let _operation = state.proxy_core_operation.lock().await;
    let serialized = sanitize_config(config)?;
    let executable = resource_tool(app, "xray").or_else(|| which::which("xray").ok())
        .ok_or_else(|| anyhow!("Xray-core executable not found. Install xray-core (Arch: xray) or bundle xray in resources/bin."))?;
    // Check the expected inbound before disturbing an existing core instance.
    if state.proxy_core.lock().is_none() && std::net::TcpListener::bind(("127.0.0.1", LOCAL_PORT)).is_err() {
        return Err(anyhow!("Port 10819 is already in use; stop the other local proxy first"));
    }
    let path = secure_config_path(state)?;
    #[cfg(unix)]
    let file = { use std::os::unix::fs::OpenOptionsExt; OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path)? };
    #[cfg(not(unix))]
    let file = OpenOptions::new().write(true).create_new(true).open(&path)?;
    let mut file = file;
    if let Err(e) = file.write_all(serialized.as_bytes()) { let _ = fs::remove_file(&path); return Err(e.into()); }
    drop(file);
    // Test imported settings with the installed core before stopping a working route.
    // Suppress stdout/stderr: core diagnostics may contain proxy secrets.
    let mut test = tokio::process::Command::new(&executable);
    test.args(["run", "-test", "-config"]).arg(&path).stdin(Stdio::null())
        .stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(12), test.status()).await {
        Ok(Ok(status)) if status.success() => {},
        _ => { let _ = fs::remove_file(&path); return Err(anyhow!("Xray rejected the configuration or timed out. Check your installed core version and profile format; existing route unchanged.")); }
    }
    stop_process(state);
    let child = match Command::new(&executable).args(["run", "-config"]).arg(&path)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        Ok(child) => child,
        Err(e) => { let _ = fs::remove_file(&path); return Err(e.into()); }
    };
    *state.proxy_core.lock() = Some(RunningCore { child, config_path:path });
    let mut listening = false;
    for _ in 0..35 {
        if let Some(core) = state.proxy_core.lock().as_mut() {
            if core.child.try_wait()?.is_some() { break; }
        }
        if tokio::net::TcpStream::connect(("127.0.0.1", LOCAL_PORT)).await.is_ok() { listening = true; break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if !listening {
        stop_process(state);
        return Err(anyhow!("Xray exited or did not open its local SOCKS listener. Validate the config with xray run -test -config <file>."));
    }
    {
        let mut settings = state.settings.read().clone();
        if route_downloads { settings.proxy_url = LOCAL_URL.into(); settings.proxy_enabled = true; }
        else if settings.proxy_url == LOCAL_URL { settings.proxy_enabled = false; }
        if let Err(e) = state.db.save_app_settings(&settings) { stop_process(state); return Err(e.into()); }
        *state.settings.write() = settings;
    }
    Ok(json!({"running":true,"port":LOCAL_PORT,"proxy_url":LOCAL_URL,"routed":route_downloads}))
}

pub async fn stop(state: &AppState) -> Result<Value> {
    let _operation = state.proxy_core_operation.lock().await;
    stop_process(state);
    // Stopping the process is not consent to bypass the selected proxy.
    Ok(json!({"running":false}))
}

fn stop_process(state: &AppState) {
    if let Some(mut running) = state.proxy_core.lock().take() {
        let _ = running.child.kill(); let _ = running.child.wait();
        let _ = fs::remove_file(&running.config_path);
    }
}

pub fn status(state: &AppState) -> Result<Value> {
    let mut lock = state.proxy_core.lock();
    let died = if let Some(core) = lock.as_mut() { core.child.try_wait()?.is_some() } else { false };
    if died { lock.take(); }
    let running = lock.is_some();
    drop(lock);
    let settings = state.settings.read();
    Ok(json!({"running":running,"port":LOCAL_PORT,"proxy_url":LOCAL_URL,
        "routed":settings.proxy_enabled && settings.proxy_url == LOCAL_URL}))
}

#[cfg(test)]
mod tests {
    use super::sanitize_config;
    #[test]
    fn replaces_untrusted_public_inbounds_but_preserves_outbound() {
        let value = sanitize_config(r#"{"inbounds":[{"listen":"0.0.0.0","port":80}],"outbounds":[{"protocol":"vless","settings":{}}]}"#).unwrap();
        assert!(!value.contains("0.0.0.0"));
        assert!(value.contains("127.0.0.1"));
        assert!(value.contains("vless"));
        assert!(sanitize_config(r#"{"outbounds":[]}"#).is_err());
    }
}
