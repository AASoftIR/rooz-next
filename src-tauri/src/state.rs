use crate::{db::Db, models::{AppSettings, BrowserCapture}, telegram::TelegramBridge};
use parking_lot::{Mutex, RwLock};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{atomic::{AtomicBool, AtomicI64}, Arc},
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Db>,
    pub settings: Arc<RwLock<AppSettings>>,
    pub queue_tx: mpsc::UnboundedSender<String>,
    pub controls: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub telegram: Arc<TelegramBridge>,
    pub data_dir: PathBuf,
    pub pending_captures: Arc<Mutex<HashMap<String, BrowserCapture>>>,
    pub browser_last_seen: Arc<AtomicI64>,
    pub bridge_listening: Arc<AtomicBool>,
    pub pairing_until: Arc<AtomicI64>,
    pub proxy_core_operation: Arc<tokio::sync::Mutex<()>>,
    pub proxy_core: Arc<Mutex<Option<crate::proxy_core::RunningCore>>>,
}
