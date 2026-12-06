use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub source_url: String,
    pub output_path: String,
    pub status: String,
    pub progress: f64,
    pub downloaded_bytes: i64,
    pub total_bytes: i64,
    pub speed_bps: i64,
    pub eta_seconds: i64,
    pub priority: i64,
    pub list_id: Option<String>,
    pub batch_id: Option<String>,
    pub metadata: Value,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewJob {
    pub kind: String,
    pub title: String,
    pub source_url: String,
    pub output_path: String,
    pub list_id: Option<String>,
    pub batch_id: Option<String>,
    pub priority: Option<i64>,
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct JobPatch {
    pub status: Option<String>,
    pub progress: Option<f64>,
    pub downloaded_bytes: Option<i64>,
    pub total_bytes: Option<i64>,
    pub speed_bps: Option<i64>,
    pub eta_seconds: Option<i64>,
    pub error: Option<Option<String>>,
    pub output_path: Option<String>,
    pub title: Option<String>,
    pub completed_at: Option<Option<i64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadList {
    pub id: String,
    pub name: String,
    pub color: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartCategoryRule {
    pub name: String,
    pub extensions: Vec<String>,
    pub domains: Vec<String>,
    pub subdir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureRule {
    pub name: String,
    pub enabled: bool,
    pub host_pattern: String,
    pub extension_pattern: String,
    pub min_bytes: i64,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramAccount {
    pub id: String,
    pub label: String,
    pub api_id: i64,
    pub api_hash: String,
    pub phone: String,
    pub session_path: String,
    pub created_at: i64,
    pub last_used_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramAutomation {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub account_id: String,
    pub peer_id: i64,
    pub peer_title: String,
    pub interval_seconds: i64,
    pub media_types: Vec<String>,
    pub caption_regex: Option<String>,
    pub output_dir: String,
    pub list_id: Option<String>,
    pub auto_start: bool,
    pub last_message_id: i64,
    pub last_run_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub list_id: String,
    pub run_at: i64,
    pub repeat_mode: String,
    pub final_action: String,
    pub wake_before_seconds: i64,
    pub last_run_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub download_dir: String,
    pub max_active_jobs: usize,
    pub max_jobs_per_host: usize,
    pub http_connections: usize,
    pub http_chunk_mib: u64,
    pub proxy_url: String,
    pub proxy_enabled: bool,
    pub auto_start_queue: bool,
    pub bridge_port: u16,
    pub bridge_token: String,
    pub youtube_concurrent_fragments: usize,
    pub youtube_cookie_mode: String,
    pub youtube_cookies_browser: String,
    pub youtube_cookies_file: String,
    pub youtube_inspect_limit: usize,
    pub telegram_default_interval: i64,
    pub browser_offer_window: bool,
    pub browser_discovery_enabled: bool,
    pub browser_media_min_bytes: i64,
    pub smart_categories_enabled: bool,
    pub categories: Vec<SmartCategoryRule>,
    pub capture_rules: Vec<CaptureRule>,
    pub bandwidth_mode: String,
    pub bandwidth_limit_kbps: u64,
    pub duplicate_policy: String,
    pub auto_extract_archives: bool,
    pub verify_checksums: bool,
    pub web_lab_browser: String,
    pub web_lab_timeout_seconds: u64,
}

impl Default for AppSettings {
    fn default() -> Self {
        let home = dirs::download_dir()
            .unwrap_or_else(|| std::path::PathBuf::from("."))
            .join("OmniGet");
        Self {
            download_dir: home.to_string_lossy().to_string(),
            max_active_jobs: 3,
            max_jobs_per_host: 2,
            http_connections: 16,
            http_chunk_mib: 4,
            proxy_url: String::new(),
            proxy_enabled: false,
            auto_start_queue: true,
            bridge_port: 17991,
            bridge_token: String::new(),
            youtube_concurrent_fragments: 8,
            youtube_cookie_mode: "auto".into(),
            youtube_cookies_browser: String::new(),
            youtube_cookies_file: String::new(),
            youtube_inspect_limit: 120,
            telegram_default_interval: 30,
            browser_offer_window: true,
            browser_discovery_enabled: true,
            browser_media_min_bytes: 64 * 1024,
            smart_categories_enabled: true,
            categories: vec![
                SmartCategoryRule { name: "Video".into(), extensions: vec!["mp4".into(),"mkv".into(),"webm".into(),"mov".into(),"avi".into(),"m3u8".into(),"mpd".into()], domains: vec![], subdir: "Video".into() },
                SmartCategoryRule { name: "Music".into(), extensions: vec!["mp3".into(),"flac".into(),"m4a".into(),"aac".into(),"opus".into(),"wav".into()], domains: vec![], subdir: "Music".into() },
                SmartCategoryRule { name: "Documents".into(), extensions: vec!["pdf".into(),"doc".into(),"docx".into(),"xls".into(),"xlsx".into(),"ppt".into(),"pptx".into(),"txt".into(),"epub".into()], domains: vec![], subdir: "Documents".into() },
                SmartCategoryRule { name: "Archives".into(), extensions: vec!["zip".into(),"7z".into(),"rar".into(),"tar".into(),"gz".into(),"xz".into(),"zst".into()], domains: vec![], subdir: "Archives".into() },
                SmartCategoryRule { name: "Images".into(), extensions: vec!["jpg".into(),"jpeg".into(),"png".into(),"gif".into(),"webp".into(),"svg".into(),"avif".into()], domains: vec![], subdir: "Images".into() },
                SmartCategoryRule { name: "Programs".into(), extensions: vec!["exe".into(),"msi".into(),"appimage".into(),"deb".into(),"rpm".into(),"pkg.tar.zst".into(),"apk".into()], domains: vec![], subdir: "Programs".into() },
            ],
            capture_rules: vec![],
            bandwidth_mode: "turbo".into(),
            bandwidth_limit_kbps: 0,
            duplicate_policy: "ask".into(),
            auto_extract_archives: false,
            verify_checksums: true,
            web_lab_browser: "auto".into(),
            web_lab_timeout_seconds: 35,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardStats {
    pub queued: i64,
    pub active: i64,
    pub completed: i64,
    pub failed: i64,
    pub downloaded_bytes: i64,
    pub active_speed_bps: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryItem {
    pub id: String,
    pub job_id: String,
    pub title: String,
    pub source: String,
    pub kind: String,
    pub path: String,
    pub size: i64,
    pub completed_at: i64,
    pub exists: bool,
    pub metadata: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnqueueRequest {
    pub url: String,
    pub title: Option<String>,
    pub output_dir: Option<String>,
    pub list_id: Option<String>,
    pub headers: Option<Value>,
    pub checksum_sha256: Option<String>,
    pub mirrors: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YouTubeInspectEntry {
    pub id: String,
    pub title: String,
    pub url: String,
    pub webpage_url: String,
    pub duration: Option<f64>,
    pub uploader: Option<String>,
    pub thumbnail: Option<String>,
    pub entry_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YouTubeInspectResult {
    pub title: String,
    pub source_type: String,
    pub webpage_url: String,
    pub thumbnail: Option<String>,
    pub entries: Vec<YouTubeInspectEntry>,
    pub cookie_source: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YoutubeEnqueueRequest {
    pub url: String,
    pub title: String,
    pub format: String,
    pub output_dir: Option<String>,
    pub list_id: Option<String>,
    pub audio_only: bool,
    pub audio_format: Option<String>,
    pub subtitles: bool,
    pub sponsorblock: bool,
    #[serde(default)]
    pub download_archive: bool,
    #[serde(default)]
    pub split_chapters: bool,
    #[serde(default)]
    pub write_description: bool,
    #[serde(default)]
    pub write_thumbnail: bool,
    #[serde(default)]
    pub write_info_json: bool,
    #[serde(default)]
    pub subtitle_format: Option<String>,
    #[serde(default)]
    pub merge_container: Option<String>,
    #[serde(default)]
    pub clip_start: Option<u64>,
    #[serde(default)]
    pub clip_end: Option<u64>,
    #[serde(default)]
    pub subtitle_languages: Option<String>,
    pub cookie_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocialEnqueueRequest {
    pub url: String,
    pub title: String,
    pub output_dir: Option<String>,
    pub list_id: Option<String>,
    pub audio_only: bool,
    pub cookie_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaToolRequest {
    pub input: String,
    pub output: String,
    pub preset: String,
    pub start: Option<String>,
    pub end: Option<String>,
    pub secondary_input: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    pub crf: Option<i64>,
    pub video_bitrate: Option<String>,
    pub audio_bitrate: Option<String>,
    pub text: Option<String>,
    pub position: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolStatus {
    pub name: String,
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserCapture {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub referrer: String,
    pub cookies: String,
    pub user_agent: String,
    pub content_type: String,
    pub size: i64,
    pub page_url: String,
    pub page_title: String,
    pub status: String,
    pub created_at: i64,
    pub job_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserResourceInput {
    pub url: String,
    pub page_url: String,
    pub page_title: String,
    pub tab_id: i64,
    pub kind: String,
    pub mime: String,
    pub filename: String,
    pub size: i64,
    pub source: String,
    pub referrer: String,
    pub cookies: String,
    pub user_agent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserResource {
    pub id: String,
    pub url: String,
    pub page_url: String,
    pub page_title: String,
    pub tab_id: i64,
    pub kind: String,
    pub mime: String,
    pub filename: String,
    pub size: i64,
    pub source: String,
    pub referrer: String,
    pub cookies: String,
    pub user_agent: String,
    pub created_at: i64,
    pub last_seen_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageAnalyzeRequest {
    pub url: String,
    pub query: Option<String>,
    pub include_regex: Option<String>,
    pub exclude_regex: Option<String>,
    pub max_depth: i64,
    pub same_origin: bool,
    pub dynamic: bool,
    pub smart_interact: bool,
    pub auto_scroll: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageAnalyzeResult {
    pub title: String,
    pub final_url: String,
    pub mode: String,
    pub browser: Option<String>,
    pub resources: Vec<BrowserResourceInput>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrabberProject {
    pub id: String,
    pub name: String,
    pub url: String,
    pub settings: Value,
    pub created_at: i64,
    pub last_run_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramReplyRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub account_id: String,
    pub peer_id: i64,
    pub peer_title: String,
    pub only_private: bool,
    pub match_mode: String,
    pub pattern: String,
    pub response_text: String,
    pub download_media: bool,
    pub interval_seconds: i64,
    pub cooldown_seconds: i64,
    pub cursor: Value,
    pub last_run_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramEnqueueItem {
    pub peer_id: i64,
    pub message_id: i64,
    pub title: String,
    #[serde(default)]
    pub source_kind: Option<String>,
    #[serde(default)]
    pub asset_index: Option<i64>,
    #[serde(default)]
    pub skip_existing: bool,
    #[serde(default)]
    pub expected_media_id: Option<String>,
}
