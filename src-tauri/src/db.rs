use crate::models::*;
use anyhow::{anyhow, Result};
use crate::clock::unix_timestamp;
use parking_lot::Mutex;
use rusqlite::{named_params, params, Connection, OptionalExtension, Row};
use serde_json::Value;
use std::{path::Path, sync::atomic::{AtomicI64, Ordering}};
use uuid::Uuid;

pub struct Db {
    conn: Mutex<Connection>,
    radar_last_prune: AtomicI64,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
            }
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        let db = Self { conn: Mutex::new(conn), radar_last_prune: AtomicI64::new(0) };
        db.migrate()?;
        db.prune_browser_resources()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<()> {
        self.conn.lock().execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                source_url TEXT NOT NULL,
                output_path TEXT NOT NULL,
                status TEXT NOT NULL,
                progress REAL NOT NULL DEFAULT 0,
                downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                speed_bps INTEGER NOT NULL DEFAULT 0,
                eta_seconds INTEGER NOT NULL DEFAULT 0,
                priority INTEGER NOT NULL DEFAULT 0,
                list_id TEXT,
                batch_id TEXT,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                completed_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, priority DESC, created_at ASC);
            CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_url, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_jobs_list ON jobs(list_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_jobs_completed ON jobs(completed_at DESC);

            CREATE TABLE IF NOT EXISTS download_lists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                color TEXT NOT NULL DEFAULT '#7c5cff',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS telegram_accounts (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL UNIQUE,
                api_id INTEGER NOT NULL,
                api_hash TEXT NOT NULL,
                phone TEXT NOT NULL,
                session_path TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS telegram_automations (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                account_id TEXT NOT NULL,
                peer_id INTEGER NOT NULL,
                peer_title TEXT NOT NULL,
                interval_seconds INTEGER NOT NULL DEFAULT 30,
                media_types_json TEXT NOT NULL DEFAULT '[]',
                caption_regex TEXT,
                output_dir TEXT NOT NULL,
                list_id TEXT,
                auto_start INTEGER NOT NULL DEFAULT 1,
                last_message_id INTEGER NOT NULL DEFAULT 0,
                last_run_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(account_id) REFERENCES telegram_accounts(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                list_id TEXT NOT NULL,
                run_at INTEGER NOT NULL,
                repeat_mode TEXT NOT NULL DEFAULT 'once',
                final_action TEXT NOT NULL DEFAULT 'none',
                wake_before_seconds INTEGER NOT NULL DEFAULT 0,
                last_run_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS browser_resources (
                id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                page_url TEXT NOT NULL DEFAULT '',
                page_title TEXT NOT NULL DEFAULT '',
                tab_id INTEGER NOT NULL DEFAULT 0,
                kind TEXT NOT NULL DEFAULT 'file',
                mime TEXT NOT NULL DEFAULT '',
                filename TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'browser',
                referrer TEXT NOT NULL DEFAULT '',
                cookies TEXT NOT NULL DEFAULT '',
                user_agent TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                last_seen_at INTEGER NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_resources_unique ON browser_resources(page_url,url);
            CREATE INDEX IF NOT EXISTS idx_browser_resources_seen ON browser_resources(last_seen_at DESC);

            CREATE TABLE IF NOT EXISTS grabber_projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                settings_json TEXT NOT NULL DEFAULT '{}',
                created_at INTEGER NOT NULL,
                last_run_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS telegram_reply_rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                account_id TEXT NOT NULL,
                peer_id INTEGER NOT NULL DEFAULT 0,
                peer_title TEXT NOT NULL DEFAULT '',
                only_private INTEGER NOT NULL DEFAULT 1,
                match_mode TEXT NOT NULL DEFAULT 'contains',
                pattern TEXT NOT NULL DEFAULT '',
                response_text TEXT NOT NULL DEFAULT '',
                download_media INTEGER NOT NULL DEFAULT 0,
                interval_seconds INTEGER NOT NULL DEFAULT 15,
                cooldown_seconds INTEGER NOT NULL DEFAULT 60,
                cursor_json TEXT NOT NULL DEFAULT '{}',
                last_run_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(account_id) REFERENCES telegram_accounts(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            "#,
        )?;
        // Previous builds persisted cookies for every passively observed URL.
        // Those credentials are unnecessary for discovery and must not survive
        // an upgrade. Explicitly captured downloads keep their job metadata.
        self.conn.lock().execute("UPDATE browser_resources SET cookies='' WHERE cookies<>''", [])?;
        Ok(())
    }

    pub fn recover_interrupted(&self) -> Result<()> {
        self.conn.lock().execute("UPDATE jobs SET status='queued', speed_bps=0, eta_seconds=0 WHERE status IN ('starting','downloading')", [])?;
        Ok(())
    }

    pub fn insert_job(&self, new: &NewJob) -> Result<Job> { self.insert_job_with_status(new, "queued") }

    pub fn insert_job_with_status(&self, new: &NewJob, status: &str) -> Result<Job> {
        if !matches!(status,"queued"|"paused") { return Err(anyhow!("Invalid initial job state")); }
        let id = Uuid::new_v4().to_string();
        let now = unix_timestamp();
        let priority = new.priority.unwrap_or(0);
        self.conn.lock().execute(
            "INSERT INTO jobs(id,kind,title,source_url,output_path,status,priority,list_id,batch_id,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                id,
                new.kind,
                new.title,
                new.source_url,
                new.output_path,
                status,
                priority,
                new.list_id,
                new.batch_id,
                new.metadata.to_string(),
                now,
                now
            ],
        )?;
        self.get_job(&id)?.ok_or_else(|| anyhow!("inserted job disappeared"))
    }

    pub fn get_job(&self, id: &str) -> Result<Option<Job>> {
        self.conn
            .lock()
            .query_row("SELECT * FROM jobs WHERE id=?", [id], row_to_job)
            .optional()
            .map_err(Into::into)
    }

    pub fn list_jobs(&self, status: Option<&str>, list_id: Option<&str>, limit: i64, offset: i64) -> Result<Vec<Job>> {
        let conn = self.conn.lock();
        let mut out = Vec::new();
        match (status, list_id) {
            (Some(s), Some(l)) => {
                let mut st = conn.prepare("SELECT * FROM jobs WHERE status=? AND list_id=? ORDER BY priority DESC, created_at DESC LIMIT ? OFFSET ?")?;
                let rows = st.query_map(params![s, l, limit, offset], row_to_job)?;
                for row in rows { out.push(row?); }
            }
            (Some(s), None) => {
                let mut st = conn.prepare("SELECT * FROM jobs WHERE status=? ORDER BY priority DESC, created_at DESC LIMIT ? OFFSET ?")?;
                let rows = st.query_map(params![s, limit, offset], row_to_job)?;
                for row in rows { out.push(row?); }
            }
            (None, Some(l)) => {
                let mut st = conn.prepare("SELECT * FROM jobs WHERE list_id=? ORDER BY priority DESC, created_at DESC LIMIT ? OFFSET ?")?;
                let rows = st.query_map(params![l, limit, offset], row_to_job)?;
                for row in rows { out.push(row?); }
            }
            (None, None) => {
                let mut st = conn.prepare("SELECT * FROM jobs ORDER BY CASE status WHEN 'downloading' THEN 0 WHEN 'queued' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, priority DESC, created_at DESC LIMIT ? OFFSET ?")?;
                let rows = st.query_map(params![limit, offset], row_to_job)?;
                for row in rows { out.push(row?); }
            }
        }
        Ok(out)
    }

    pub fn queued_jobs(&self, limit: i64) -> Result<Vec<Job>> {
        let conn = self.conn.lock();
        let mut query = conn.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY priority DESC,created_at ASC,rowid ASC LIMIT ?")?;
        let rows = query.query_map([limit], row_to_job)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn update_job(&self, id: &str, patch: &JobPatch) -> Result<()> {
        // Progress updates arrive several times a second. Avoid SELECT * and
        // JSON metadata deserialization before every single SQLite UPDATE.
        // Nullable fields use an explicit flag so Some(None) clears them.
        let changed = self.conn.lock().execute(
            "UPDATE jobs SET title=COALESCE(:title,title),output_path=COALESCE(:output,output_path),\
             status=COALESCE(:status,status),progress=COALESCE(:progress,progress),\
             downloaded_bytes=COALESCE(:downloaded,downloaded_bytes),total_bytes=COALESCE(:total,total_bytes),\
             speed_bps=COALESCE(:speed,speed_bps),eta_seconds=COALESCE(:eta,eta_seconds),\
             error=CASE WHEN :set_error=1 THEN :error ELSE error END,\
             completed_at=CASE WHEN :set_completed=1 THEN :completed ELSE completed_at END,\
             updated_at=:updated WHERE id=:id",
            named_params! {
                ":title": patch.title.as_deref(), ":output": patch.output_path.as_deref(),
                ":status": patch.status.as_deref(), ":progress": patch.progress,
                ":downloaded": patch.downloaded_bytes, ":total": patch.total_bytes,
                ":speed": patch.speed_bps, ":eta": patch.eta_seconds,
                ":set_error": patch.error.is_some(), ":error": patch.error.as_ref().and_then(|e| e.as_deref()),
                ":set_completed": patch.completed_at.is_some(), ":completed": patch.completed_at.flatten(),
                ":updated": unix_timestamp(), ":id": id,
            },
        )?;
        if changed == 0 { return Err(anyhow!("job not found")); }
        Ok(())
    }

    pub fn set_job_priority(&self, id: &str, priority: i64) -> Result<()> {
        let changed = self.conn.lock().execute(
            "UPDATE jobs SET priority=?,updated_at=? WHERE id=? AND status IN ('queued','paused','failed')",
            params![priority, unix_timestamp(), id],
        )?;
        if changed == 0 { return Err(anyhow!("only queued, paused or failed jobs can change priority")); }
        Ok(())
    }

    pub fn delete_job(&self, id: &str) -> Result<()> {
        self.conn.lock().execute("DELETE FROM jobs WHERE id=?", [id])?;
        Ok(())
    }

    pub fn latest_job_for_url(&self, url: &str) -> Result<Option<Job>> {
        self.conn.lock()
            .query_row(
                "SELECT * FROM jobs WHERE source_url=? ORDER BY created_at DESC LIMIT 1",
                [url],
                row_to_job,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn dashboard(&self) -> Result<DashboardStats> {
        let conn = self.conn.lock();
        let count = |status: &str| -> Result<i64> {
            Ok(conn.query_row("SELECT COUNT(*) FROM jobs WHERE status=?", [status], |r| r.get(0))?)
        };
        let downloaded_bytes: i64 = conn.query_row(
            "SELECT COALESCE(SUM(total_bytes),0) FROM jobs WHERE status='completed'",
            [], |r| r.get(0))?;
        let active: i64 = conn.query_row(
            "SELECT COUNT(*) FROM jobs WHERE status IN ('starting','downloading')",
            [], |r| r.get(0))?;
        let active_speed_bps: i64 = conn.query_row(
            "SELECT COALESCE(SUM(speed_bps),0) FROM jobs WHERE status='downloading'",
            [], |r| r.get(0))?;
        Ok(DashboardStats {
            queued: count("queued")?, active, completed: count("completed")?, failed: count("failed")?, downloaded_bytes, active_speed_bps,
        })
    }

    pub fn add_list(&self, name: &str, color: &str) -> Result<DownloadList> {
        let id = Uuid::new_v4().to_string();
        let now = unix_timestamp();
        self.conn.lock().execute("INSERT INTO download_lists(id,name,color,created_at) VALUES(?,?,?,?)", params![id, name.trim(), color, now])?;
        Ok(DownloadList { id, name: name.trim().to_string(), color: color.to_string(), created_at: now })
    }

    pub fn lists(&self) -> Result<Vec<DownloadList>> {
        let conn = self.conn.lock();
        let mut st = conn.prepare("SELECT id,name,color,created_at FROM download_lists ORDER BY created_at")?;
        let rows = st.query_map([], |r| Ok(DownloadList { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, created_at: r.get(3)? }))?;
        let mut out = vec![];
        for r in rows { out.push(r?); }
        Ok(out)
    }

    pub fn add_account(&self, account: &TelegramAccount) -> Result<()> {
        self.conn.lock().execute(
            "INSERT INTO telegram_accounts(id,label,api_id,api_hash,phone,session_path,created_at,last_used_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,api_id=excluded.api_id,api_hash=excluded.api_hash,phone=excluded.phone,session_path=excluded.session_path,last_used_at=excluded.last_used_at",
            params![account.id, account.label, account.api_id, account.api_hash, account.phone, account.session_path, account.created_at, account.last_used_at])?;
        Ok(())
    }

    pub fn accounts(&self) -> Result<Vec<TelegramAccount>> {
        let conn = self.conn.lock();
        let mut st = conn.prepare("SELECT id,label,api_id,api_hash,phone,session_path,created_at,last_used_at FROM telegram_accounts ORDER BY label")?;
        let rows = st.query_map([], |r| Ok(TelegramAccount { id:r.get(0)?, label:r.get(1)?, api_id:r.get(2)?, api_hash:r.get(3)?, phone:r.get(4)?, session_path:r.get(5)?, created_at:r.get(6)?, last_used_at:r.get(7)? }))?;
        let mut out=vec![]; for r in rows { out.push(r?); } Ok(out)
    }

    pub fn account(&self, id: &str) -> Result<Option<TelegramAccount>> {
        self.conn.lock().query_row("SELECT id,label,api_id,api_hash,phone,session_path,created_at,last_used_at FROM telegram_accounts WHERE id=?", [id], |r| Ok(TelegramAccount { id:r.get(0)?, label:r.get(1)?, api_id:r.get(2)?, api_hash:r.get(3)?, phone:r.get(4)?, session_path:r.get(5)?, created_at:r.get(6)?, last_used_at:r.get(7)? })).optional().map_err(Into::into)
    }

    pub fn remove_account(&self, id: &str) -> Result<()> {
        self.conn.lock().execute("DELETE FROM telegram_accounts WHERE id=?", [id])?; Ok(())
    }

    pub fn prune_browser_resources(&self) -> Result<()> {
        let now = unix_timestamp();
        let conn = self.conn.lock();
        conn.execute("DELETE FROM browser_resources WHERE last_seen_at < ?", [now - 7 * 86400])?;
        conn.execute("DELETE FROM browser_resources WHERE id IN (SELECT id FROM browser_resources ORDER BY last_seen_at DESC,id DESC LIMIT -1 OFFSET 5000)", [])?;
        self.radar_last_prune.store(now, Ordering::Relaxed);
        Ok(())
    }

    pub fn upsert_browser_resources(&self, items: &[BrowserResourceInput]) -> Result<Vec<BrowserResource>> {
        let now = unix_timestamp();
        let mut conn = self.conn.lock();
        let tx = conn.transaction()?;
        let mut out = Vec::new();
        for item in items {
            let existing: Option<String> = tx
                .query_row(
                    "SELECT id FROM browser_resources WHERE page_url=? AND url=?",
                    params![item.page_url, item.url],
                    |r| r.get(0),
                )
                .optional()?;
            let id = existing.unwrap_or_else(|| Uuid::new_v4().to_string());
            tx.execute(
                "INSERT INTO browser_resources(id,url,page_url,page_title,tab_id,kind,mime,filename,size,source,referrer,cookies,user_agent,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(page_url,url) DO UPDATE SET page_title=excluded.page_title,tab_id=excluded.tab_id,kind=excluded.kind,mime=excluded.mime,filename=CASE WHEN excluded.filename<>'' THEN excluded.filename ELSE browser_resources.filename END,size=MAX(browser_resources.size,excluded.size),source=excluded.source,referrer=excluded.referrer,cookies='',user_agent=CASE WHEN excluded.user_agent<>'' THEN excluded.user_agent ELSE browser_resources.user_agent END,last_seen_at=excluded.last_seen_at",
                params![id,item.url,item.page_url,item.page_title,item.tab_id,item.kind,item.mime,item.filename,item.size,item.source,item.referrer,"",item.user_agent,now,now],
            )?;
            out.push(BrowserResource {
                id,
                url:item.url.clone(), page_url:item.page_url.clone(), page_title:item.page_title.clone(), tab_id:item.tab_id,
                kind:item.kind.clone(), mime:item.mime.clone(), filename:item.filename.clone(), size:item.size,
                source:item.source.clone(), referrer:item.referrer.clone(), cookies:String::new(), user_agent:item.user_agent.clone(),
                created_at:now, last_seen_at:now,
            });
        }
        tx.commit()?;
        drop(conn);
        if now - self.radar_last_prune.load(Ordering::Relaxed) >= 300 { self.prune_browser_resources()?; }
        Ok(out)
    }

    pub fn browser_resources(&self, page_url: Option<&str>, query: Option<&str>, limit: i64) -> Result<Vec<BrowserResource>> {
        let conn = self.conn.lock();
        let mut out = Vec::new();
        if let Some(page) = page_url.filter(|v| !v.trim().is_empty()) {
            let mut st=conn.prepare("SELECT id,url,page_url,page_title,tab_id,kind,mime,filename,size,source,referrer,cookies,user_agent,created_at,last_seen_at FROM browser_resources WHERE page_url=? ORDER BY last_seen_at DESC LIMIT ?")?;
            let rows=st.query_map(params![page,limit], row_to_browser_resource)?;
            for r in rows { out.push(r?); }
        } else if let Some(q)=query.filter(|v| !v.trim().is_empty()) {
            let like=format!("%{}%",q.trim());
            let mut st=conn.prepare("SELECT id,url,page_url,page_title,tab_id,kind,mime,filename,size,source,referrer,cookies,user_agent,created_at,last_seen_at FROM browser_resources WHERE url LIKE ? OR filename LIKE ? OR mime LIKE ? OR page_title LIKE ? ORDER BY last_seen_at DESC LIMIT ?")?;
            let rows=st.query_map(params![&like,&like,&like,&like,limit], row_to_browser_resource)?;
            for r in rows { out.push(r?); }
        } else {
            let mut st=conn.prepare("SELECT id,url,page_url,page_title,tab_id,kind,mime,filename,size,source,referrer,cookies,user_agent,created_at,last_seen_at FROM browser_resources ORDER BY last_seen_at DESC LIMIT ?")?;
            let rows=st.query_map([limit], row_to_browser_resource)?;
            for r in rows { out.push(r?); }
        }
        Ok(out)
    }

    pub fn clear_browser_resources(&self, page_url: Option<&str>) -> Result<()> {
        if let Some(page)=page_url.filter(|v| !v.trim().is_empty()) {
            self.conn.lock().execute("DELETE FROM browser_resources WHERE page_url=?",[page])?;
        } else {
            self.conn.lock().execute("DELETE FROM browser_resources",[])?;
        }
        Ok(())
    }

    pub fn grabber_projects(&self) -> Result<Vec<GrabberProject>> {
        let conn=self.conn.lock();
        let mut st=conn.prepare("SELECT id,name,url,settings_json,created_at,last_run_at FROM grabber_projects ORDER BY created_at DESC")?;
        let rows=st.query_map([],|r|{let js:String=r.get(3)?;Ok(GrabberProject{id:r.get(0)?,name:r.get(1)?,url:r.get(2)?,settings:serde_json::from_str(&js).unwrap_or(Value::Object(Default::default())),created_at:r.get(4)?,last_run_at:r.get(5)?})})?;
        let mut out=vec![];for r in rows{out.push(r?);}Ok(out)
    }

    pub fn upsert_grabber_project(&self, p:&GrabberProject)->Result<()> {
        self.conn.lock().execute("INSERT INTO grabber_projects(id,name,url,settings_json,created_at,last_run_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,settings_json=excluded.settings_json,last_run_at=excluded.last_run_at",params![p.id,p.name,p.url,p.settings.to_string(),p.created_at,p.last_run_at])?;Ok(())
    }
    pub fn delete_grabber_project(&self,id:&str)->Result<()> {self.conn.lock().execute("DELETE FROM grabber_projects WHERE id=?",[id])?;Ok(())}
    pub fn mark_grabber_run(&self,id:&str,ts:i64)->Result<()> {self.conn.lock().execute("UPDATE grabber_projects SET last_run_at=? WHERE id=?",params![ts,id])?;Ok(())}

    pub fn reply_rules(&self)->Result<Vec<TelegramReplyRule>> {
        let conn=self.conn.lock();
        let mut st=conn.prepare("SELECT id,name,enabled,account_id,peer_id,peer_title,only_private,match_mode,pattern,response_text,download_media,interval_seconds,cooldown_seconds,cursor_json,last_run_at,created_at FROM telegram_reply_rules ORDER BY created_at DESC")?;
        let rows=st.query_map([],|r|{let cursor:String=r.get(13)?;Ok(TelegramReplyRule{id:r.get(0)?,name:r.get(1)?,enabled:r.get::<_,i64>(2)?!=0,account_id:r.get(3)?,peer_id:r.get(4)?,peer_title:r.get(5)?,only_private:r.get::<_,i64>(6)?!=0,match_mode:r.get(7)?,pattern:r.get(8)?,response_text:r.get(9)?,download_media:r.get::<_,i64>(10)?!=0,interval_seconds:r.get(11)?,cooldown_seconds:r.get(12)?,cursor:serde_json::from_str(&cursor).unwrap_or(Value::Object(Default::default())),last_run_at:r.get(14)?,created_at:r.get(15)?})})?;
        let mut out=vec![];for r in rows{out.push(r?);}Ok(out)
    }
    pub fn upsert_reply_rule(&self,r:&TelegramReplyRule)->Result<()> {self.conn.lock().execute("INSERT INTO telegram_reply_rules(id,name,enabled,account_id,peer_id,peer_title,only_private,match_mode,pattern,response_text,download_media,interval_seconds,cooldown_seconds,cursor_json,last_run_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,account_id=excluded.account_id,peer_id=excluded.peer_id,peer_title=excluded.peer_title,only_private=excluded.only_private,match_mode=excluded.match_mode,pattern=excluded.pattern,response_text=excluded.response_text,download_media=excluded.download_media,interval_seconds=excluded.interval_seconds,cooldown_seconds=excluded.cooldown_seconds,cursor_json=excluded.cursor_json,last_run_at=excluded.last_run_at",params![r.id,r.name,r.enabled as i64,r.account_id,r.peer_id,r.peer_title,r.only_private as i64,r.match_mode,r.pattern,r.response_text,r.download_media as i64,r.interval_seconds,r.cooldown_seconds,r.cursor.to_string(),r.last_run_at,r.created_at])?;Ok(())}
    pub fn delete_reply_rule(&self,id:&str)->Result<()> {self.conn.lock().execute("DELETE FROM telegram_reply_rules WHERE id=?",[id])?;Ok(())}
    pub fn set_reply_rule_state(&self,id:&str,cursor:&Value,last_run_at:i64)->Result<()> {self.conn.lock().execute("UPDATE telegram_reply_rules SET cursor_json=?,last_run_at=? WHERE id=?",params![cursor.to_string(),last_run_at,id])?;Ok(())}

    pub fn save_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.lock().execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])?; Ok(())
    }

    pub fn load_setting(&self, key: &str) -> Result<Option<String>> {
        self.conn.lock().query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0)).optional().map_err(Into::into)
    }

    pub fn save_app_settings(&self, settings: &AppSettings) -> Result<()> {
        self.save_setting("app", &serde_json::to_string(settings)?)
    }

    pub fn load_app_settings(&self) -> Result<AppSettings> {
        if let Some(v) = self.load_setting("app")? {
            Ok(serde_json::from_str(&v).unwrap_or_default())
        } else { Ok(AppSettings::default()) }
    }

    pub fn library(&self, query: Option<&str>, limit: i64, offset: i64) -> Result<Vec<LibraryItem>> {
        let conn = self.conn.lock();
        let mut out = Vec::new();
        if let Some(q) = query.filter(|s| !s.trim().is_empty()) {
            let like = format!("%{}%", q.trim());
            let mut st = conn.prepare("SELECT id,title,source_url,kind,output_path,total_bytes,completed_at,metadata_json FROM jobs WHERE status='completed' AND (title LIKE ? OR source_url LIKE ? OR output_path LIKE ?) ORDER BY completed_at DESC LIMIT ? OFFSET ?")?;
            let rows = st.query_map(params![&like, &like, &like, limit, offset], row_to_library)?;
            for r in rows { out.push(r?); }
        } else {
            let mut st = conn.prepare("SELECT id,title,source_url,kind,output_path,total_bytes,completed_at,metadata_json FROM jobs WHERE status='completed' ORDER BY completed_at DESC LIMIT ? OFFSET ?")?;
            let rows = st.query_map(params![limit, offset], row_to_library)?;
            for r in rows { out.push(r?); }
        }
        drop(conn);
        for item in &mut out { item.exists = Path::new(&item.path).exists(); }
        Ok(out)
    }

    pub fn automations(&self) -> Result<Vec<TelegramAutomation>> {
        let conn = self.conn.lock();
        let mut st = conn.prepare("SELECT id,name,enabled,account_id,peer_id,peer_title,interval_seconds,media_types_json,caption_regex,output_dir,list_id,auto_start,last_message_id,last_run_at,created_at FROM telegram_automations ORDER BY created_at DESC")?;
        let rows=st.query_map([], |r| {
            let media_json:String=r.get(7)?;
            Ok(TelegramAutomation { id:r.get(0)?,name:r.get(1)?,enabled:r.get::<_,i64>(2)?!=0,account_id:r.get(3)?,peer_id:r.get(4)?,peer_title:r.get(5)?,interval_seconds:r.get(6)?,media_types:serde_json::from_str(&media_json).unwrap_or_default(),caption_regex:r.get(8)?,output_dir:r.get(9)?,list_id:r.get(10)?,auto_start:r.get::<_,i64>(11)?!=0,last_message_id:r.get(12)?,last_run_at:r.get(13)?,created_at:r.get(14)? })
        })?;
        let mut out=vec![]; for r in rows {out.push(r?);} Ok(out)
    }

    pub fn upsert_automation(&self, a: &TelegramAutomation) -> Result<()> {
        self.conn.lock().execute("INSERT INTO telegram_automations(id,name,enabled,account_id,peer_id,peer_title,interval_seconds,media_types_json,caption_regex,output_dir,list_id,auto_start,last_message_id,last_run_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,account_id=excluded.account_id,peer_id=excluded.peer_id,peer_title=excluded.peer_title,interval_seconds=excluded.interval_seconds,media_types_json=excluded.media_types_json,caption_regex=excluded.caption_regex,output_dir=excluded.output_dir,list_id=excluded.list_id,auto_start=excluded.auto_start,last_message_id=excluded.last_message_id,last_run_at=excluded.last_run_at",
            params![a.id,a.name,a.enabled as i64,a.account_id,a.peer_id,a.peer_title,a.interval_seconds,serde_json::to_string(&a.media_types)?,a.caption_regex,a.output_dir,a.list_id,a.auto_start as i64,a.last_message_id,a.last_run_at,a.created_at])?; Ok(())
    }

    pub fn delete_automation(&self, id:&str)->Result<()> { self.conn.lock().execute("DELETE FROM telegram_automations WHERE id=?",[id])?; Ok(()) }
    pub fn set_automation_cursor(&self,id:&str,last_message_id:i64,last_run_at:i64)->Result<()> { self.conn.lock().execute("UPDATE telegram_automations SET last_message_id=?,last_run_at=? WHERE id=?",params![last_message_id,last_run_at,id])?; Ok(()) }

    pub fn schedules(&self)->Result<Vec<Schedule>> {
        let conn=self.conn.lock(); let mut st=conn.prepare("SELECT id,name,enabled,list_id,run_at,repeat_mode,final_action,wake_before_seconds,last_run_at,created_at FROM schedules ORDER BY run_at")?;
        let rows=st.query_map([],|r|Ok(Schedule{id:r.get(0)?,name:r.get(1)?,enabled:r.get::<_,i64>(2)?!=0,list_id:r.get(3)?,run_at:r.get(4)?,repeat_mode:r.get(5)?,final_action:r.get(6)?,wake_before_seconds:r.get(7)?,last_run_at:r.get(8)?,created_at:r.get(9)?}))?;
        let mut out=vec![]; for r in rows {out.push(r?);} Ok(out)
    }
    pub fn upsert_schedule(&self,s:&Schedule)->Result<()> { self.conn.lock().execute("INSERT INTO schedules(id,name,enabled,list_id,run_at,repeat_mode,final_action,wake_before_seconds,last_run_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,list_id=excluded.list_id,run_at=excluded.run_at,repeat_mode=excluded.repeat_mode,final_action=excluded.final_action,wake_before_seconds=excluded.wake_before_seconds,last_run_at=excluded.last_run_at",params![s.id,s.name,s.enabled as i64,s.list_id,s.run_at,s.repeat_mode,s.final_action,s.wake_before_seconds,s.last_run_at,s.created_at])?; Ok(()) }
    pub fn delete_schedule(&self,id:&str)->Result<()> { self.conn.lock().execute("DELETE FROM schedules WHERE id=?",[id])?; Ok(()) }
    pub fn mark_schedule_run(&self,id:&str,run_at:i64,next_run:Option<i64>)->Result<()> {
        if let Some(next)=next_run { self.conn.lock().execute("UPDATE schedules SET last_run_at=?,run_at=? WHERE id=?",params![run_at,next,id])?; }
        else { self.conn.lock().execute("UPDATE schedules SET last_run_at=?,enabled=0 WHERE id=?",params![run_at,id])?; }
        Ok(())
    }

    pub fn list_jobs_for_list(&self,list_id:&str)->Result<Vec<Job>> { self.list_jobs(None,Some(list_id),10_000,0) }
}

fn row_to_job(r: &Row<'_>) -> rusqlite::Result<Job> {
    let meta: String = r.get("metadata_json")?;
    Ok(Job {
        id:r.get("id")?, kind:r.get("kind")?, title:r.get("title")?, source_url:r.get("source_url")?, output_path:r.get("output_path")?, status:r.get("status")?, progress:r.get("progress")?, downloaded_bytes:r.get("downloaded_bytes")?, total_bytes:r.get("total_bytes")?, speed_bps:r.get("speed_bps")?, eta_seconds:r.get("eta_seconds")?, priority:r.get("priority")?, list_id:r.get("list_id")?, batch_id:r.get("batch_id")?, metadata:serde_json::from_str(&meta).unwrap_or(Value::Object(Default::default())), error:r.get("error")?, created_at:r.get("created_at")?, updated_at:r.get("updated_at")?, completed_at:r.get("completed_at")?
    })
}

fn row_to_browser_resource(r:&Row<'_>)->rusqlite::Result<BrowserResource>{
    Ok(BrowserResource{id:r.get(0)?,url:r.get(1)?,page_url:r.get(2)?,page_title:r.get(3)?,tab_id:r.get(4)?,kind:r.get(5)?,mime:r.get(6)?,filename:r.get(7)?,size:r.get(8)?,source:r.get(9)?,referrer:r.get(10)?,cookies:r.get(11)?,user_agent:r.get(12)?,created_at:r.get(13)?,last_seen_at:r.get(14)?})
}

fn row_to_library(r:&Row<'_>)->rusqlite::Result<LibraryItem>{
    let id:String=r.get(0)?; let meta:String=r.get(7)?;
    Ok(LibraryItem{id:id.clone(),job_id:id,title:r.get(1)?,source:r.get(2)?,kind:r.get(3)?,path:r.get(4)?,size:r.get(5)?,completed_at:r.get::<_,Option<i64>>(6)?.unwrap_or(0),exists:false,metadata:serde_json::from_str(&meta).unwrap_or(Value::Object(Default::default()))})
}


#[cfg(test)]
mod sqlite_security_tests {
    #[test]
    fn bundled_sqlite_meets_security_floor() {
        assert!(rusqlite::version_number() >= 3_054_000,
            "SQLite runtime below security floor: {}", rusqlite::version());
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE smoke (id INTEGER PRIMARY KEY, value TEXT NOT NULL);").unwrap();
        conn.execute("INSERT INTO smoke VALUES (?1, ?2)", rusqlite::params![1, "test"]).unwrap();
        let value: String = conn.query_row("SELECT value FROM smoke WHERE id = ?1", [1], |row| row.get(0)).unwrap();
        assert_eq!(value, "test");
    }
}
