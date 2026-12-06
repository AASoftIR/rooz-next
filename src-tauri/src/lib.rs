mod automation;
mod bridge;
mod capture_window;
mod commands;
mod clock;
mod db;
mod engine;
mod media;
mod models;
mod postprocess;
mod proxy_core;
mod queue;
mod social;
mod state;
mod system;
mod telegram;
mod tools;
mod youtube;
mod web_lab;

use crate::{db::Db, state::AppState, telegram::TelegramBridge};
use parking_lot::{Mutex, RwLock};
use std::{collections::HashMap, sync::{atomic::{AtomicBool, AtomicI64}, Arc}};
use tauri::Manager;
use tokio::sync::mpsc;
use uuid::Uuid;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db = Arc::new(Db::open(&data_dir.join("omniget.sqlite3"))?);
            db.recover_interrupted()?;
            let mut settings = db.load_app_settings()?;
            // Keep the selected explicit proxy route across restarts. A dead core must not silently fall back to direct downloads.
            if settings.bridge_token.trim().is_empty() || !settings.bridge_token.starts_with("og2_") {
                settings.bridge_token = format!("og2_{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
                db.save_app_settings(&settings)?;
            }
            std::fs::create_dir_all(&settings.download_dir)?;
            let (queue_tx, queue_rx) = mpsc::unbounded_channel();
            let telegram = Arc::new(TelegramBridge::new(app.handle().clone()));
            let state = AppState {
                db,
                settings: Arc::new(RwLock::new(settings)),
                queue_tx,
                controls: Arc::new(Mutex::new(HashMap::new())),
                telegram,
                data_dir,
                pending_captures: Arc::new(Mutex::new(HashMap::new())),
                browser_last_seen: Arc::new(AtomicI64::new(0)),
                bridge_listening: Arc::new(AtomicBool::new(false)),
                pairing_until: Arc::new(AtomicI64::new(0)),
                proxy_core_operation: Arc::new(tokio::sync::Mutex::new(())),
                proxy_core: Arc::new(Mutex::new(None)),
            };
            queue::spawn_runner(queue_rx, state.clone(), app.handle().clone());
            automation::spawn(state.clone(), app.handle().clone());
            bridge::spawn(state.clone(), app.handle().clone());
            if state.settings.read().auto_start_queue { queue::send_queued(&state); }
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_dashboard,
            commands::list_jobs,
            commands::list_library,
            commands::list_download_lists,
            commands::create_download_list,
            commands::enqueue_url,
            commands::enqueue_batch,
            commands::diagnose_url,
            commands::benchmark_http,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::retry_job,
            commands::remove_job,
            commands::batch_job_action,
            commands::set_jobs_priority,
            commands::export_job_report,
            commands::youtube_inspect,
            commands::enqueue_youtube,
            commands::enqueue_youtube_batch,
            commands::youtube_cookie_candidates,
            commands::social_inspect,
            commands::enqueue_social,
            commands::get_settings,
            commands::save_settings,
            commands::proxy_core_start,
            commands::proxy_core_stop,
            commands::proxy_core_status,
            commands::tool_status,
            commands::media_presets,
            commands::run_media_tool,
            commands::media_probe,
            commands::open_path,
            commands::reveal_path,
            commands::browser_pairing,
            commands::browser_allow_pairing,
            commands::browser_revoke_pairing,
            commands::verify_library_file,
            commands::browser_pending_captures,
            commands::browser_get_capture,
            commands::browser_resources,
            commands::browser_clear_resources,
            commands::enqueue_browser_resources,
            commands::web_analyze_page,
            commands::grabber_projects,
            commands::save_grabber_project,
            commands::delete_grabber_project,
            commands::browser_resolve_capture,
            commands::close_capture_window,
            commands::telegram_login_start,
            commands::telegram_login_bot,
            commands::telegram_login_code,
            commands::telegram_login_password,
            commands::telegram_accounts,
            commands::telegram_import_session,
            commands::telegram_remove_account,
            commands::telegram_rpc,
            commands::telegram_enqueue_message,
            commands::telegram_enqueue_messages,
            commands::telegram_automations,
            commands::save_telegram_automation,
            commands::delete_telegram_automation,
            commands::telegram_reply_rules,
            commands::save_telegram_reply_rule,
            commands::delete_telegram_reply_rule,
            commands::schedules,
            commands::save_schedule,
            commands::delete_schedule,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OmniGet");
}
