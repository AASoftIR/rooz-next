use crate::state::AppState;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Open a compact, focused download-offer window instead of hiding capture
/// decisions inside the main OmniGet window. This mirrors the workflow people
/// expect from desktop download managers: the browser pauses the native
/// download, this window comes to the front, and the user decides where/how to
/// save it.
pub fn show(app: &AppHandle, capture_id: &str) -> tauri::Result<()> {
    let suffix: String = capture_id.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect();
    let label = format!("capture-{suffix}");
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.set_always_on_top(true);
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?capture={}", urlencoding::encode(capture_id)).into());
    let window = WebviewWindowBuilder::new(app, label, url)
        .title("OmniGet — Download File Info")
        .inner_size(720.0, 650.0)
        .min_inner_size(620.0, 520.0)
        .resizable(true)
        .decorations(true)
        .always_on_top(true)
        .focused(true)
        .center()
        .prevent_overflow()
        .build()?;
    let _ = window.set_focus();
    // If the user closes the native offer window with the window-manager X,
    // treat that as a rejection. Otherwise the browser download would remain
    // paused until the extension's two-minute safety timeout expires.
    let app_for_close = app.clone();
    let capture_for_close = capture_id.to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let state = app_for_close.state::<AppState>();
            let mut captures = state.pending_captures.lock();
            if let Some(capture) = captures.get_mut(&capture_for_close) {
                if capture.status == "pending" {
                    capture.status = "rejected".into();
                }
            }
        }
    });
    Ok(())
}
