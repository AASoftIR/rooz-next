use crate::models::ToolStatus;
use std::{path::{Path, PathBuf}, process::Command};
use tauri::{AppHandle, Manager};

pub fn resource_tool(app: &AppHandle, name: &str) -> Option<PathBuf> {
    if let Ok(root) = std::env::var("OMNIGET_RESOURCES") {
        let p = Path::new(&root).join("bin").join(name);
        if p.exists() { return Some(p); }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidates = [
            resource_dir.join("bin").join(name),
            resource_dir.join("resources").join("bin").join(name),
        ];
        for p in candidates { if p.exists() { return Some(p); } }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidates = [
                dir.join("../lib/omniget/resources/bin").join(name),
                dir.join("resources/bin").join(name),
            ];
            for p in candidates { if p.exists() { return Some(p); } }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/bin").join(name);
    if dev.exists() { return Some(dev); }
    which::which(name).ok()
}

pub fn system_tool(name: &str) -> Option<PathBuf> { which::which(name).ok() }

pub fn tool_status(app: &AppHandle, name: &str, bundled: bool) -> ToolStatus {
    let path = if bundled { resource_tool(app, name) } else { system_tool(name) };
    let version = path.as_ref().and_then(|p| {
        Command::new(p).arg("--version").output().ok().map(|o| {
            let s = if o.stdout.is_empty() { String::from_utf8_lossy(&o.stderr).to_string() } else { String::from_utf8_lossy(&o.stdout).to_string() };
            s.lines().next().unwrap_or_default().trim().to_string()
        })
    });
    ToolStatus { name: name.to_string(), available: path.is_some(), path: path.map(|p| p.to_string_lossy().to_string()), version }
}
