//! Rooz native core. Uses the SAME database directory as Rooz C/GTK v0.1.
//! WebView can be hidden while this process continues to deliver reminders.
mod routines;
mod calendar;
mod ai;
mod voice_capture;
mod voice_output;
mod host_command;
mod iran_briefing;
mod network;
mod daily_ledger;
use chrono::{Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::PathBuf, process::Stdio, sync::{Mutex,atomic::{AtomicBool,Ordering}}, thread, time::Duration as Sleep};
static VOICE_PENDING:AtomicBool=AtomicBool::new(false);
// KDE can report the old fullscreen state for a short time after set_fullscreen.
// Track the intended mode instead of toggling against that asynchronous value.
static NATIVE_FRAME:AtomicBool=AtomicBool::new(false);
static FULLSCREEN_TARGET:AtomicBool=AtomicBool::new(false);
static WINDOW_TRANSITION:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
use tauri::{Manager, LogicalSize, PhysicalPosition, Emitter};
use tauri_plugin_notification::NotificationExt;

struct Database(Mutex<Connection>);

type AppResult<T> = Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct Task {
    id: i64,
    title: String,
    details: String,
    due_date: String,
    due_time: String,
    category: String,
    done: bool,
    priority: i64,
    recurrence: String,
    remind_before: i64,
    position: i64,
    alerted_for: String,
    snooze_until: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct Note {
    id: i64,
    title: String,
    body: String,
    body_format: String,
    category: String,
    updated_at: i64,
}

#[derive(Debug,Clone,Serialize,Deserialize)]
struct FocusSession { id:i64, task_id:Option<i64>, started_at:i64, completed_at:i64, duration_seconds:i64 }

#[derive(Debug,Deserialize)]
struct PlanMove { id:i64, due_time:String }

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Snapshot {
    tasks: Vec<Task>,
    notes: Vec<Note>,
    routines: Vec<routines::Routine>,
    routine_completions: Vec<routines::RoutineCompletion>,
    routine_items: Vec<routines::RoutineItem>,
    routine_item_completions: Vec<routines::RoutineItemCompletion>,
    focus_sessions: Vec<FocusSession>,
    settings: std::collections::HashMap<String, String>,
}

const FIELDS: &str = "id,title,details,due_date,due_time,category,done,priority,recurrence,remind_before,position,alerted_for,snooze_until";

fn data_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        .join("rooz").join("rooz.db")
}

fn open_db() -> Result<Connection, Box<dyn std::error::Error>> {
    let path = data_path();
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
    let db = Connection::open(path)?;
    db.busy_timeout(Sleep::from_secs(3))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;
        CREATE TABLE IF NOT EXISTS tasks(
          id INTEGER PRIMARY KEY, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
          due_date TEXT NOT NULL, due_time TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'Personal',
          done INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
          recurrence TEXT NOT NULL DEFAULT 'none', remind_before INTEGER NOT NULL DEFAULT 0,
          position INTEGER NOT NULL DEFAULT 0, alerted_for TEXT NOT NULL DEFAULT '',
          snooze_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER)));
        CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks(due_date,position,id);
        CREATE TABLE IF NOT EXISTS notes(
          id INTEGER PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'Personal', updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER)));
        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at DESC);
        CREATE TABLE IF NOT EXISTS completions(
          id INTEGER PRIMARY KEY,task_id INTEGER NOT NULL,finished_at INTEGER NOT NULL,date TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);")?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS focus_sessions(
        id INTEGER PRIMARY KEY,
        task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
        started_at INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
        duration_seconds INTEGER NOT NULL CHECK(duration_seconds BETWEEN 60 AND 7200));
        CREATE INDEX IF NOT EXISTS idx_focus_sessions_time ON focus_sessions(completed_at DESC,id DESC);")?;
    // Non-destructive upgrade from v0.1: old note bodies remain Markdown.
    let mut meta_stmt = db.prepare("PRAGMA table_info(notes)")?;
    let mut format_rows = meta_stmt.query_map([], |row| row.get::<_, String>(1))?;
    let has_format = format_rows.any(|name| name.map(|name| name == "body_format").unwrap_or(false));
    drop(format_rows);
    drop(meta_stmt);
    if !has_format {
        db.execute("ALTER TABLE notes ADD COLUMN body_format TEXT NOT NULL DEFAULT 'markdown'", [])?;
    }
    routines::init_schema(&db)?;
    ai::init_schema(&db)?;
    daily_ledger::init(&db)?;
    advance_recurring(&db)?;
    daily_ledger::ensure_day(&db,Local::now().date_naive());
    Ok(db)
}

fn task_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get(0)?, title: row.get(1)?, details: row.get(2)?,
        due_date: row.get(3)?, due_time: row.get(4)?, category: row.get(5)?,
        done: row.get::<_, i64>(6)? != 0, priority: row.get(7)?,
        recurrence: row.get(8)?, remind_before: row.get(9)?, position: row.get(10)?,
        alerted_for: row.get(11)?, snooze_until: row.get(12)?,
    })
}
fn note_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note { id: row.get(0)?, title: row.get(1)?, body: row.get(2)?,
        category: row.get(3)?, updated_at: row.get(4)?, body_format: row.get(5)? })
}
fn select_task(db: &Connection, id: i64) -> AppResult<Task> {
    db.query_row(&format!("SELECT {FIELDS} FROM tasks WHERE id=?1"), [id], task_row)
        .map_err(|e| e.to_string())
}
fn all_tasks(db: &Connection) -> AppResult<Vec<Task>> {
    let mut stmt = db.prepare(&format!("SELECT {FIELDS} FROM tasks ORDER BY due_date,done,position,id"))
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], task_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())
}
fn all_notes(db: &Connection) -> AppResult<Vec<Note>> {
    let mut stmt = db.prepare("SELECT id,title,body,category,updated_at,body_format FROM notes ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], note_row).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())
}
fn focus_history(db:&Connection)->AppResult<Vec<FocusSession>>{
    let mut stmt=db.prepare("SELECT id,task_id,started_at,completed_at,duration_seconds FROM focus_sessions ORDER BY completed_at DESC,id DESC LIMIT 1500").map_err(|e|e.to_string())?;
    let rows=stmt.query_map([],|r|Ok(FocusSession{id:r.get(0)?,task_id:r.get(1)?,started_at:r.get(2)?,completed_at:r.get(3)?,duration_seconds:r.get(4)?})).map_err(|e|e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())
}
fn advance_recurring(db: &Connection) -> rusqlite::Result<()> {
    let today = Local::now().date_naive();
    let mut stmt = db.prepare("SELECT id,due_date,recurrence FROM tasks WHERE recurrence IN ('daily','weekly') AND due_date < ?1")?;
    let rows = stmt.query_map([today.to_string()], |r| Ok((r.get::<_,i64>(0)?, r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?;
    let records: Vec<_> = rows.filter_map(Result::ok).collect();
    for (id, date, repeat) in records {
        let Some(mut due) = NaiveDate::parse_from_str(&date, "%Y-%m-%d").ok() else { continue; };
        let step = if repeat == "daily" { 1 } else { 7 };
        let elapsed = (today - due).num_days();
        let advances = (elapsed + step - 1) / step;
        due += Duration::days(advances * step);
        // Completion history is preserved, while old occurrences no longer block new ones.
        db.execute("UPDATE tasks SET due_date=?1,done=0,alerted_for='',snooze_until=0 WHERE id=?2",
            params![due.to_string(), id])?;
    }
    Ok(())
}
fn with_db<T>(db: tauri::State<'_, Database>, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
    let conn = db.0.lock().map_err(|_| "database lock poisoned".to_string())?;
    let before:i64=conn.query_row("SELECT COALESCE(MAX(id),0) FROM daily_actions WHERE kind NOT LIKE 'note_%'",[],|r|r.get(0)).unwrap_or(0);
    let result=f(&conn);
    let after:i64=conn.query_row("SELECT COALESCE(MAX(id),0) FROM daily_actions WHERE kind NOT LIKE 'note_%'",[],|r|r.get(0)).unwrap_or(before);
    if result.is_ok() && after!=before {if let Err(e)=daily_ledger::record(&conn){eprintln!("Daily ledger: {e}");}}
    result
}

#[tauri::command]
async fn daily_stats(app:tauri::AppHandle)->AppResult<Vec<serde_json::Value>>{tauri::async_runtime::spawn_blocking(move||{let state=app.state::<Database>();let c=state.0.lock().map_err(|_|"database lock poisoned".to_string())?;daily_ledger::history(&c)}).await.map_err(|e|e.to_string())?}
// Created lazily: no extra WebView, animation or mic while disabled.
#[tauri::command]
fn toggle_companion(app:tauri::AppHandle)->AppResult<bool>{
 if let Some(w)=app.get_webview_window("companion") {if w.is_visible().unwrap_or(false){w.hide().map_err(|e|e.to_string())?;let _=w.emit("rooz-companion-visibility",false);return Ok(false);}w.show().map_err(|e|e.to_string())?;let _=w.emit("rooz-companion-visibility",true);return Ok(true);}
 let w=tauri::WebviewWindowBuilder::new(&app,"companion",tauri::WebviewUrl::App("companion.html".into()))
  .title("Rooz — Companion [right]").inner_size(300.0,300.0).resizable(false).decorations(false).transparent(true).always_on_top(true).skip_taskbar(true).focused(false).visible(false).build().map_err(|e|e.to_string())?;
 position_companion(&w,"right")?;w.show().map_err(|e|e.to_string())?;Ok(true)
}
fn position_companion(w:&tauri::WebviewWindow,station:&str)->AppResult<()> {
 if !["left","middle","right"].contains(&station){return Err("Unknown companion station".into());}
 w.set_title(&format!("Rooz — Companion [{station}]")).map_err(|e|e.to_string())?;
 if let (Some(m),Ok(size))=(w.current_monitor().ok().flatten().or_else(||w.primary_monitor().ok().flatten()),w.outer_size()){
  let free=m.size().width.saturating_sub(size.width).saturating_sub(36) as i32;
  let x=m.position().x+18+match station{"left"=>0,"middle"=>free/2,_=>free};
  let y=m.position().y+(m.size().height as i32-size.height as i32-80).max(0);
  // Wayland movement is delegated to the KWin caption/state handler.
  let _=w.set_position(PhysicalPosition::new(x,y));
 }Ok(())
}
#[tauri::command]
fn companion_step(window:tauri::WebviewWindow,station:String)->AppResult<()> {if window.label()!="companion"{return Err("Companion window only".into());}position_companion(&window,&station)}
#[tauri::command]
fn companion_open(app:tauri::AppHandle,voice:bool)->AppResult<()> {
 if let Some(w)=app.get_webview_window("main"){w.show().map_err(|e|e.to_string())?;let _=w.set_focus();if dock_enabled(){place_bottom_right(&w);}let _=w.emit("rooz-window-shown",true);let _=w.emit("rooz-navigate",if voice{"voice"}else{"today"});}Ok(())
}
// Tauri exposes native directional resizing through its core window JS API.
// Cancel any pending fullscreen restoration before the frontend starts a drag.
#[tauri::command]
fn prepare_resize(window:tauri::WebviewWindow)->AppResult<bool> {
 if window.label()!="main" {return Err("Main window only".into());}
 if FULLSCREEN_TARGET.load(Ordering::SeqCst) || window.is_fullscreen().map_err(|e|e.to_string())? {return Ok(false);}
 WINDOW_TRANSITION.fetch_add(1,Ordering::SeqCst);
 Ok(true)
}
#[tauri::command]
fn bootstrap(db: tauri::State<'_, Database>) -> AppResult<Snapshot> {
    with_db(db, |c| {
        advance_recurring(c).map_err(|e| e.to_string())?;
        let mut stmt = c.prepare("SELECT key,value FROM settings").map_err(|e| e.to_string())?;
        let settings = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<std::collections::HashMap<_,_>,_>>().map_err(|e| e.to_string())?;
        Ok(Snapshot { tasks:all_tasks(c)?, notes:all_notes(c)?, routines:routines::list(c)?, routine_completions:routines::history(c)?, routine_items:routines::items(c)?, routine_item_completions:routines::item_history(c)?, focus_sessions:focus_history(c)?, settings })
    })
}

#[tauri::command]
fn log_focus_session(db:tauri::State<'_,Database>,task_id:Option<i64>,started_at:i64,duration_seconds:i64)->AppResult<FocusSession>{
    if !(60..=7200).contains(&duration_seconds){return Err("Focus duration must be 1–120 minutes".into());}
    let now=Local::now().timestamp();
    if started_at>now+5 || started_at<now-7*86400 {return Err("Invalid focus session start time".into());}
    with_db(db,|c|{
        if let Some(id)=task_id{if id<=0||c.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",[id],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?==0{
            return Err("Focus target no longer exists".into());
        }}
        c.execute("INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(?1,?2,?3,?4)",params![task_id,started_at,now,duration_seconds]).map_err(|e|e.to_string())?;
        Ok(FocusSession{id:c.last_insert_rowid(),task_id,started_at,completed_at:now,duration_seconds})
    })
}

/// One explicit confirmation schedules a day atomically; failures leave every
/// original date and time intact. Recurring/future/done/fixed-time tasks are
/// intentionally protected from bulk rescheduling.
#[tauri::command]
fn apply_day_plan(db:tauri::State<'_,Database>,date:String,moves:Vec<PlanMove>)->AppResult<Vec<Task>>{
    if NaiveDate::parse_from_str(&date,"%Y-%m-%d").is_err()||moves.is_empty()||moves.len()>24 {return Err("Invalid day plan".into());}
    with_db(db,|c|{
        c.execute_batch("SAVEPOINT rooz_autoplan").map_err(|e|e.to_string())?;
        let result:AppResult<Vec<Task>>=(||{
            let mut seen_ids=std::collections::HashSet::new();
            let mut changed=Vec::with_capacity(moves.len());
            let mut position:i64=c.query_row("SELECT COALESCE(MAX(position)+1,0) FROM tasks WHERE due_date=?1",[&date],|r|r.get(0)).map_err(|e|e.to_string())?;
            for item in moves{
                if item.id<=0||!seen_ids.insert(item.id)||NaiveTime::parse_from_str(&item.due_time,"%H:%M").is_err(){return Err("Duplicate task or invalid time in day plan".into());}
                let changed_rows=c.execute("UPDATE tasks SET due_date=?1,due_time=?2,position=?3,alerted_for='',snooze_until=0
                    WHERE id=?4 AND due_date<=?1 AND due_time='' AND done=0 AND recurrence='none'",
                    params![date,item.due_time,position,item.id]).map_err(|e|e.to_string())?;
                if changed_rows!=1{return Err("Plan is stale: a task was moved, completed, or made recurring. Refresh the proposal".into());}
                changed.push(select_task(c,item.id)?);position+=1;
            }
            Ok(changed)
        })();
        match result{
            Ok(changes)=>{c.execute_batch("RELEASE SAVEPOINT rooz_autoplan").map_err(|e|e.to_string())?;Ok(changes)},
            Err(error)=>{let _=c.execute_batch("ROLLBACK TO SAVEPOINT rooz_autoplan; RELEASE SAVEPOINT rooz_autoplan");Err(error)}
        }
    })
}

#[tauri::command]
fn save_routine(db: tauri::State<'_, Database>, routine: routines::Routine) -> AppResult<routines::Routine> {
    with_db(db, |c| routines::save(c, routine))
}
#[tauri::command]
fn save_routine_plan(db: tauri::State<'_,Database>, routine:routines::Routine, items:Vec<routines::RoutineItem>)->AppResult<routines::PlanResult>{
    with_db(db,|c|routines::save_plan(c,routine,items))
}
#[tauri::command]
fn toggle_routine_item(db:tauri::State<'_,Database>, item_id:i64,date:String)->AppResult<routines::ItemToggleResult>{
    with_db(db,|c|routines::toggle_item(c,item_id,&date))
}
#[tauri::command]
fn set_routine_enabled(db: tauri::State<'_, Database>, id: i64, enabled: bool) -> AppResult<routines::Routine> {
    with_db(db, |c| routines::set_enabled(c, id, enabled))
}
#[tauri::command]
fn delete_routine(db: tauri::State<'_, Database>, id: i64) -> AppResult<()> {
    with_db(db, |c| routines::delete(c, id))
}
#[tauri::command]
fn complete_routine(db: tauri::State<'_, Database>, id: i64, date: String) -> AppResult<routines::RoutineCompletion> {
    with_db(db, |c| routines::complete(c, id, &date))
}
#[tauri::command]
fn undo_routine(db: tauri::State<'_, Database>, id: i64, date: String) -> AppResult<()> {
    with_db(db, |c| routines::undo(c, id, &date))
}

#[tauri::command]
fn save_task(db: tauri::State<'_, Database>, task: Task) -> AppResult<Task> {
    let title = task.title.trim();
    if title.is_empty() || title.chars().count() > 500 { return Err("Task title must be 1–500 characters".into()); }
    if NaiveDate::parse_from_str(&task.due_date, "%Y-%m-%d").is_err() { return Err("Invalid task date".into()); }
    if !task.due_time.is_empty() && NaiveDateTime::parse_from_str(&format!("{} {}",task.due_date,task.due_time), "%Y-%m-%d %H:%M").is_err() {
        return Err("Invalid task time".into());
    }
    if !["none","daily","weekly"].contains(&task.recurrence.as_str()) { return Err("Invalid recurrence".into()); }
    with_db(db, |c| {
        let id;
        if task.id > 0 {
            c.execute("UPDATE tasks SET title=?1,details=?2,due_date=?3,due_time=?4,category=?5,done=?6,priority=?7,recurrence=?8,remind_before=?9,alerted_for='',snooze_until=0 WHERE id=?10",
                params![title,task.details,task.due_date,task.due_time,task.category,task.done as i64,task.priority,task.recurrence,task.remind_before,task.id])
                .map_err(|e| e.to_string())?;
            id=task.id;
        } else {
            c.execute("INSERT INTO tasks(title,details,due_date,due_time,category,done,priority,recurrence,remind_before,position) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,COALESCE((SELECT MAX(position)+1 FROM tasks WHERE due_date=?3),0))",
                params![title,task.details,task.due_date,task.due_time,task.category,task.done as i64,task.priority,task.recurrence,task.remind_before])
                .map_err(|e| e.to_string())?;
            id=c.last_insert_rowid();
        }
        select_task(c,id)
    })
}

#[tauri::command]
fn toggle_task(db: tauri::State<'_, Database>, id: i64) -> AppResult<Task> {
    with_db(db, |c| {
        c.execute_batch("SAVEPOINT rooz_task_toggle").map_err(|e|e.to_string())?;
        let result:AppResult<Task>=(||{
            let old=select_task(c,id)?;
            c.execute("UPDATE tasks SET done=?1 WHERE id=?2",params![if old.done {0}else{1},id]).map_err(|e|e.to_string())?;
            if old.done {
                // Undo only this occurrence's latest check-in, never historical
                // check-ins for older dates of a recurring task.
                c.execute("DELETE FROM completions WHERE id=(SELECT id FROM completions WHERE task_id=?1 AND date=?2 ORDER BY id DESC LIMIT 1)",params![id,old.due_date]).map_err(|e|e.to_string())?;
            }else{
                c.execute("INSERT INTO completions(task_id,finished_at,date) VALUES(?1,CAST(strftime('%s','now') AS INTEGER),?2)",params![id,old.due_date]).map_err(|e|e.to_string())?;
            }
            select_task(c,id)
        })();
        match result{
            Ok(task)=>{c.execute_batch("RELEASE SAVEPOINT rooz_task_toggle").map_err(|e|e.to_string())?;Ok(task)},
            Err(error)=>{let _=c.execute_batch("ROLLBACK TO SAVEPOINT rooz_task_toggle; RELEASE SAVEPOINT rooz_task_toggle");Err(error)}
        }
    })
}

/// Bring missed one-off tasks into today's list without losing their details
/// or silently changing any recurring schedule. The operation is atomic.
#[tauri::command]
fn carry_overdue(db:tauri::State<'_,Database>)->AppResult<Vec<Task>>{
    with_db(db,|c|{
        let today=Local::now().format("%Y-%m-%d").to_string();
        c.execute_batch("SAVEPOINT rooz_carry_overdue").map_err(|e|e.to_string())?;
        let result:AppResult<Vec<Task>>=(||{
            let mut stmt=c.prepare("SELECT id FROM tasks WHERE due_date<?1 AND done=0 AND recurrence='none' ORDER BY due_date,position,id LIMIT 2000").map_err(|e|e.to_string())?;
            let ids=stmt.query_map([&today],|row|row.get::<_,i64>(0)).map_err(|e|e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())?;
            let mut position:i64=c.query_row("SELECT COALESCE(MAX(position)+1,0) FROM tasks WHERE due_date=?1",[&today],|row|row.get(0)).map_err(|e|e.to_string())?;
            let mut changed=Vec::with_capacity(ids.len());
            for id in ids{
                c.execute("UPDATE tasks SET due_date=?1,position=?2,alerted_for='',snooze_until=0 WHERE id=?3",params![today,position,id]).map_err(|e|e.to_string())?;
                changed.push(select_task(c,id)?);
                position+=1;
            }
            Ok(changed)
        })();
        match result{
            Ok(changed)=>{c.execute_batch("RELEASE SAVEPOINT rooz_carry_overdue").map_err(|e|e.to_string())?;Ok(changed)},
            Err(error)=>{let _=c.execute_batch("ROLLBACK TO SAVEPOINT rooz_carry_overdue; RELEASE SAVEPOINT rooz_carry_overdue");Err(error)}
        }
    })
}

#[tauri::command]
fn delete_task(db: tauri::State<'_, Database>, id: i64) -> AppResult<()> {
    with_db(db, |c| { c.execute("DELETE FROM tasks WHERE id=?1",[id]).map_err(|e|e.to_string())?; Ok(()) })
}
#[tauri::command]
fn reorder_tasks(db: tauri::State<'_, Database>, ids: Vec<i64>) -> AppResult<()> {
    with_db(db, |c| {
        // Only apply bounded updates for a list of IDs supplied by the UI.
        if ids.len() > 5000 { return Err("Too many tasks".into()); }
        for (position,id) in ids.iter().enumerate() {
            c.execute("UPDATE tasks SET position=?1 WHERE id=?2",params![position as i64,id]).map_err(|e|e.to_string())?;
        }
        Ok(())
    })
}

#[tauri::command]
fn save_note(db: tauri::State<'_,Database>, note: Note) -> AppResult<Note> {
    if note.body.len() > 2_000_000 { return Err("Note is too large".into()); }
    with_db(db,|c| {
        let id;
        if note.id > 0 {
            c.execute("UPDATE notes SET title=?1,body=?2,category=?3,body_format=?4,updated_at=CAST(strftime('%s','now') AS INTEGER) WHERE id=?5",
                params![note.title,note.body,note.category,note.body_format,note.id]).map_err(|e|e.to_string())?;
            id=note.id;
        } else {
            c.execute("INSERT INTO notes(title,body,category,body_format,updated_at) VALUES(?1,?2,?3,?4,CAST(strftime('%s','now') AS INTEGER))",
                params![note.title,note.body,note.category,note.body_format]).map_err(|e|e.to_string())?;
            id=c.last_insert_rowid();
        }
        c.query_row("SELECT id,title,body,category,updated_at,body_format FROM notes WHERE id=?1",[id],note_row).map_err(|e|e.to_string())
    })
}
#[tauri::command]
fn delete_note(db: tauri::State<'_, Database>, id: i64) -> AppResult<()> {
    with_db(db, |c| { c.execute("DELETE FROM notes WHERE id=?1",[id]).map_err(|e|e.to_string())?; Ok(()) })
}

/// Export to the normal Downloads folder, so AppImage/WebKit download-handler
/// differences never swallow a backup. Caller chooses only a safe basename.
#[tauri::command]
fn save_export(filename:String,content:String)->AppResult<String>{
    if filename.is_empty()||filename.len()>105||!filename.starts_with("Rooz-")||
        !filename.chars().all(|ch|ch.is_ascii_alphanumeric()||"-_.".contains(ch))||content.len()>25_000_000 {
        return Err("Invalid export name or file size".into());
    }
    let folder=dirs::download_dir().ok_or("Downloads folder unavailable")?;
    std::fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
    let path=folder.join(&filename);
    // Never overwrite an older export: all exports receive a unique name.
    let mut result=path.clone();
    for i in 1..100 {
        if !result.exists(){break;}
        result=folder.join(format!("{i}-{filename}"));
    }
    if result.exists(){return Err("Too many exports with the same name".into());}
    std::fs::write(&result,content).map_err(|e|e.to_string())?;
    Ok(result.to_string_lossy().into_owned())
}

/// Unlike portable JSON, this snapshot includes legacy task completions,
/// archived/deleted RAG records, AI history and every SQLite setting.
#[tauri::command]
async fn backup_database(app:tauri::AppHandle)->AppResult<String>{
 tauri::async_runtime::spawn_blocking(move||backup_database_inner(app.state::<Database>())).await.map_err(|e|e.to_string())?
}
fn backup_database_inner(db:tauri::State<'_,Database>)->AppResult<String>{
    let folder=dirs::download_dir().ok_or("Downloads folder unavailable")?;
    std::fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
    let base=chrono::Local::now().format("Rooz-%Y%m%d-%H%M%S-complete.sqlite").to_string();
    let mut target=folder.join(&base);
    for i in 1..100 {
        if !target.exists(){break;}
        target=folder.join(format!("{i}-{base}"));
    }
    if target.exists(){return Err("Could not find a free backup filename".into());}
    with_db(db,|c|{
        c.execute("VACUUM INTO ?1",[target.to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
        Ok(target.to_string_lossy().into_owned())
    })
}

/// Merge a Rooz JSON backup atomically. Existing records are NEVER replaced.
/// All imported routine/item IDs are remapped; dated completion history and
/// linked routine template references follow the new IDs.
#[tauri::command]
async fn import_backup(app:tauri::AppHandle,snapshot:Snapshot,skip_duplicate_tasks:Option<bool>)->AppResult<String>{
 tauri::async_runtime::spawn_blocking(move||import_backup_inner(app.state::<Database>(),snapshot,skip_duplicate_tasks.unwrap_or(false))).await.map_err(|e|e.to_string())?
}
fn import_backup_inner(db:tauri::State<'_,Database>,snapshot:Snapshot,skip_duplicate_tasks:bool)->AppResult<String>{
    if snapshot.tasks.len()>10000||snapshot.notes.len()>5000||snapshot.routines.len()>2000||
       snapshot.routine_items.len()>30000||snapshot.routine_completions.len()>30000||
       snapshot.routine_item_completions.len()>60000||snapshot.focus_sessions.len()>10000 {return Err("Backup exceeds import size limits".into());}
    with_db(db,|c|{
        use std::collections::HashMap;
        c.execute_batch("SAVEPOINT rooz_import_backup").map_err(|e|e.to_string())?;
        let result:AppResult<String>=(||{
            let mut task_count=0;
            let mut skipped=0;
            let mut task_ids:HashMap<i64,i64>=HashMap::new();
            for task in &snapshot.tasks {
                if task.title.trim().is_empty()||task.title.chars().count()>500||NaiveDate::parse_from_str(&task.due_date,"%Y-%m-%d").is_err()||
                    !["none","daily","weekly"].contains(&task.recurrence.as_str()) {return Err("Invalid task in backup".into());}
                if !task.due_time.is_empty() && NaiveTime::parse_from_str(&task.due_time,"%H:%M").is_err(){return Err("Invalid task time in backup".into());}
                // Calendar imports may intentionally skip exact event matches. Keep the existing task intact.
                if skip_duplicate_tasks {
                    let existing:Option<i64>=c.query_row("SELECT id FROM tasks WHERE title=?1 AND details=?2 AND due_date=?3 AND due_time=?4 AND recurrence=?5 ORDER BY id LIMIT 1",params![task.title,task.details,task.due_date,task.due_time,task.recurrence],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
                    if let Some(id)=existing{task_ids.insert(task.id,id);skipped+=1;continue;}
                }
                c.execute("INSERT INTO tasks(title,details,due_date,due_time,category,done,priority,recurrence,remind_before,position) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                    params![task.title,task.details,task.due_date,task.due_time,task.category,task.done as i64,task.priority,task.recurrence,task.remind_before,task.position]).map_err(|e|e.to_string())?;
                task_ids.insert(task.id,c.last_insert_rowid());
                task_count+=1;
            }
            for note in &snapshot.notes {
                if note.body.len()>2_000_000 {return Err("Note too large in backup".into());}
                c.execute("INSERT INTO notes(title,body,category,body_format,updated_at) VALUES(?1,?2,?3,?4,?5)",
                    params![note.title,note.body,note.category,note.body_format,note.updated_at]).map_err(|e|e.to_string())?;
            }
            let mut routine_ids:HashMap<i64,i64>=HashMap::new();
            for old in &snapshot.routines {
                let mut new=old.clone();new.id=0;
                let created=routines::save(c,new)?;
                routine_ids.insert(old.id,created.id);
            }
            let mut item_ids:HashMap<i64,i64>=HashMap::new();
            for old in &snapshot.routines {
                let Some(&new_id)=routine_ids.get(&old.id) else {continue};
                let mut translated=old.clone();translated.id=new_id;
                let previous:Vec<_>=snapshot.routine_items.iter().filter(|i|i.routine_id==old.id).collect();
                let checklist=previous.iter().map(|item|{
                    let mut new=(*item).clone();new.id=0;new.routine_id=new_id;
                    new.linked_routine_id=new.linked_routine_id.and_then(|id|routine_ids.get(&id).copied());
                    new
                }).collect();
                let plan=routines::save_plan(c,translated,checklist)?;
                for (before,after) in previous.iter().zip(plan.items.iter()) {item_ids.insert(before.id,after.id);}
            }
            for completion in &snapshot.routine_completions {
                if let Some(id)=routine_ids.get(&completion.routine_id){
                    c.execute("INSERT OR IGNORE INTO routine_completions(routine_id,occurrence_date,completed_at) VALUES(?1,?2,?3)",
                        params![id,completion.occurrence_date,completion.completed_at]).map_err(|e|e.to_string())?;
                }
            }
            for completion in &snapshot.routine_item_completions {
                if let Some(id)=item_ids.get(&completion.item_id){
                    c.execute("INSERT OR IGNORE INTO routine_item_completions(item_id,occurrence_date,completed_at) VALUES(?1,?2,?3)",
                        params![id,completion.occurrence_date,completion.completed_at]).map_err(|e|e.to_string())?;
                }
            }
            for focus in &snapshot.focus_sessions{
                if !(60..=7200).contains(&focus.duration_seconds)||focus.started_at<0||focus.completed_at<focus.started_at {return Err("Invalid focus session in backup".into());}
                let task_id=focus.task_id.and_then(|old|task_ids.get(&old).copied());
                c.execute("INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(?1,?2,?3,?4)",
                    params![task_id,focus.started_at,focus.completed_at,focus.duration_seconds]).map_err(|e|e.to_string())?;
            }
            Ok(format!("Merged {task_count} tasks ({skipped} exact task matches skipped), {} notes, {} routines and {} focus sessions",snapshot.notes.len(),snapshot.routines.len(),snapshot.focus_sessions.len()))
        })();
        match result {
            Ok(message)=>{c.execute_batch("RELEASE SAVEPOINT rooz_import_backup").map_err(|e|e.to_string())?;Ok(message)},
            Err(error)=>{let _=c.execute_batch("ROLLBACK TO SAVEPOINT rooz_import_backup; RELEASE SAVEPOINT rooz_import_backup");Err(error)}
        }
    })
}
#[tauri::command]
fn save_setting(db: tauri::State<'_, Database>, key: String, value: String) -> AppResult<()> {
    // Settings must remain explicitly allow-listed. This list includes every
    // control emitted by the v0.4 AI and Persian calendar forms.
    if !["language","motion","voice","reminder_chime","categories","accent","onboarding",
          "calendar_system","ai_provider","ai_policy","ai_model","ai_rag_enabled",
          "ai_proxy_enabled","ai_proxy_url","ai_stt","ai_whisper_model",
          "ai_stt_language","ai_local_voice_reply","ai_voice_sensitivity","ai_input_source","iran_city_id","window_dock",
          "ai_voice_speech","autoplan_start","autoplan_end","performance_mode","iran_notifications","iran_briefing","iran_network_mode","network_proxy_url","ai_auto_proxy","iran_timeout","iran_retry_seconds","iran_discovery","iran_browser_fallback","iran_browser_first","window_frame","day_lab_enabled","day_lab_step_minutes","day_lab_buffer","day_lab_budget","day_lab_prayer_minutes","day_lab_prayer"].contains(&key.as_str()) {
        return Err("Unknown setting".into());
    }
    if value.len() > 4000 { return Err("Setting too long".into()); }
    if key=="iran_city_id" && iran_briefing::city_by_id(value.parse().unwrap_or(-1)).is_none(){return Err("Unknown Time.ir city ID".into());}
    if key=="ai_input_source" && (value.len()>256 || value.chars().any(char::is_control)){return Err("Invalid input source".into());}
    if key=="window_dock" && !["corner","free"].contains(&value.as_str()){return Err("Invalid dock mode".into());}
    if key=="iran_network_mode" && !["auto","direct","proxy"].contains(&value.as_str()){return Err("Invalid network mode".into());}
    if key=="network_proxy_url" && !network::valid_proxy(&value){return Err("Proxy URL must include a supported scheme, host and port".into());}
    if key=="window_frame" && !["native","glass"].contains(&value.as_str()){return Err("Invalid window frame mode".into());}
    for (name,min,max) in [("iran_timeout",3,20),("iran_retry_seconds",60,1800),("day_lab_step_minutes",5,120),("day_lab_buffer",0,60),("day_lab_budget",30,720),("day_lab_prayer_minutes",5,60)] {if key==name && !value.parse::<i64>().map(|n|(min..=max).contains(&n)).unwrap_or(false){return Err(format!("Invalid {name}"));}}
    if ["ai_auto_proxy","iran_discovery","iran_browser_fallback","iran_browser_first","day_lab_enabled","day_lab_prayer","iran_notifications","iran_briefing"].contains(&key.as_str()) && !["true","false"].contains(&value.as_str()){return Err("Invalid boolean setting".into());}
    if key == "calendar_system" && !["jalali","gregorian"].contains(&value.as_str()) {return Err("Invalid calendar system".into());}
    if key == "ai_provider" && !["auto","openrouter","groq","nvidia"].contains(&value.as_str()) {return Err("Invalid AI provider".into());}
    if key == "ai_policy" && !["free","cheap","best"].contains(&value.as_str()) {return Err("Invalid AI model policy".into());}
    // Old ai_stt settings are kept for database compatibility but are ignored:
    // speech recognition now runs locally with a persistent Vosk worker.
    if key == "ai_stt" && !["groq","local"].contains(&value.as_str()) {return Err("Invalid legacy speech setting".into());}
    if key=="ai_stt_language" && !["en","fa"].contains(&value.as_str()) {return Err("Choose English or Persian for speech recognition".into());}
    if ["autoplan_start","autoplan_end"].contains(&key.as_str()) && NaiveTime::parse_from_str(&value,"%H:%M").is_err(){return Err("Planner time must be HH:MM".into());}
    if key=="performance_mode" && !["balanced","eco"].contains(&value.as_str()){return Err("Invalid performance mode".into());}
    if ["ai_rag_enabled","ai_proxy_enabled","ai_voice_speech","ai_local_voice_reply"].contains(&key.as_str()) && !["true","false"].contains(&value.as_str()) {return Err("Invalid boolean setting".into());}
    if key=="ai_voice_sensitivity" && !["low","normal","high"].contains(&value.as_str()) {return Err("Invalid microphone sensitivity".into());}
    with_db(db, |c| { c.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])
        .map_err(|e|e.to_string())?; Ok(()) })
}
#[tauri::command]
fn snooze_task(db: tauri::State<'_,Database>, id: i64, minutes: i64) -> AppResult<()> {
    if !(1..=120).contains(&minutes) { return Err("Invalid snooze duration".into()); }
    with_db(db, |c| {
        c.execute("UPDATE tasks SET snooze_until=CAST(strftime('%s','now') AS INTEGER)+?1 WHERE id=?2",params![minutes*60,id]).map_err(|e|e.to_string())?;
        Ok(())
    })
}

fn dock_enabled()->bool{ai_db().map(|db|network::setting(&db,"window_dock","corner")!="free").unwrap_or(true)}
fn place_bottom_right(window: &tauri::WebviewWindow) {
    if FULLSCREEN_TARGET.load(Ordering::SeqCst) || window.is_fullscreen().unwrap_or(false){return;}
    // Try native positioning for X11 and XWayland. Native Wayland compositors
    // can ignore set_position: the KWin script anchors the window in that case.
    // Do not skip merely because the *session* is Wayland (XWayland is possible).
    let monitor=window.current_monitor().ok().flatten()
        .or_else(||window.primary_monitor().ok().flatten());
    if let (Some(monitor), Ok(size), Ok(scale)) = (monitor, window.outer_size(), window.scale_factor()) {
        let margin = (18.0 * scale) as i32;
        let position = monitor.position();
        let area = monitor.size();
        let x = position.x + area.width as i32 - size.width as i32 - margin;
        let y = position.y + area.height as i32 - size.height as i32 - (52.0 * scale) as i32;
        if let Err(error)=window.set_position(PhysicalPosition::new(x.max(position.x), y.max(position.y))) {
            eprintln!("Rooz native window placement unavailable: {error}. KDE KWin anchor will be used on Wayland.");
        }
    }
}
fn hide_rooz(window:&tauri::WebviewWindow){voice_capture::cancel();let _=window.emit("rooz-window-hidden",true);let _=window.hide();}
fn toggle_visibility(window: &tauri::WebviewWindow) {
    let visible = window.is_visible().unwrap_or(false);
    if visible { hide_rooz(window); }
    else { let _=window.set_always_on_top(false); let _=window.show(); let _=window.set_focus(); if !window.is_fullscreen().unwrap_or(false) && dock_enabled(){place_bottom_right(window);} let _=window.emit("rooz-window-shown",true); }
}
fn ai_db()->AppResult<Connection>{
    let db=Connection::open(data_path()).map_err(|e|e.to_string())?;
    db.busy_timeout(Sleep::from_secs(4)).map_err(|e|e.to_string())?;
    Ok(db)
}
#[tauri::command]
async fn ai_status()->AppResult<ai::AiStatus> {tauri::async_runtime::spawn_blocking(||{let c=ai_db()?;Ok(ai::status(&c))}).await.map_err(|e|e.to_string())?}
#[tauri::command]
async fn iran_daily_briefing(app:tauri::AppHandle,force:bool)->AppResult<serde_json::Value>{
 tauri::async_runtime::spawn_blocking(move||{
  let c=ai_db()?;let v=iran_briefing::load(&c,force)?;
  let enabled=c.query_row("SELECT value FROM settings WHERE key='iran_notifications'",[],|r|r.get::<_,String>(0)).unwrap_or_else(|_|"true".into())=="true";
  let date=v["date"].as_str().unwrap_or("");
  let notification_key=format!("{}:{}",v["city_id"],date);
  let selected=network::setting(&c,"iran_city_id","234");
  if enabled&&v["city_id"].to_string()==selected&&!date.is_empty()&&!v["prayers"].is_null()&&!app.get_webview_window("main").map(|w|w.is_visible().unwrap_or(false)).unwrap_or(false){
   let key=format!("iran_notified:{notification_key}");
   let last=c.query_row("SELECT value FROM settings WHERE key=?1",[&key],|r|r.get::<_,String>(0)).unwrap_or_default();
   if last!=notification_key {
    let p=&v["prayers"];let mut message=format!("{}\nصبح {}  |  ظهر {}  |  مغرب {}",v["jalali"].as_str().unwrap_or(""),p["azan_morning"].as_str().unwrap_or(""),p["azan_noon"].as_str().unwrap_or(""),p["azan_night"].as_str().unwrap_or(""));
    if let Some(events)=v["events"].as_array(){for event in events.iter().take(2){if let Some(title)=event["title"].as_str(){message.push_str(" · ");message.push_str(title);}}}
    if app.notification().builder().title(format!("روز · اوقات شرعی {}",v["city"].as_str().unwrap_or(""))).body(message).show().is_ok(){let _=c.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key,notification_key]);}
   }
  }
  Ok(v)
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn import_iran_page(html:String)->AppResult<serde_json::Value>{tauri::async_runtime::spawn_blocking(move||{let db=ai_db()?;iran_briefing::import_html(&db,&html)}).await.map_err(|e|e.to_string())?}
#[tauri::command]
async fn microphone_sources()->AppResult<Vec<String>>{
 tauri::async_runtime::spawn_blocking(||{
  let output=host_command::command("timeout").args(["3s","pactl","list","short","sources"]).output().map_err(|e|e.to_string())?;
  if !output.status.success(){return Err("Could not list PulseAudio/PipeWire sources".into())}
  Ok(String::from_utf8_lossy(&output.stdout).lines().filter_map(|l|l.split_whitespace().nth(1)).filter(|s|!s.ends_with(".monitor")).map(str::to_owned).collect())
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
fn take_voice_pending()->bool{VOICE_PENDING.swap(false,Ordering::Relaxed)}
#[tauri::command]
fn ai_set_key(provider:String,key:String)->AppResult<()> {ai::set_key(provider,key)}
#[tauri::command]
async fn ai_models(provider:String)->AppResult<Vec<ai::ModelInfo>>{
    tauri::async_runtime::spawn_blocking(move||{
        let c=ai_db()?;ai::models(&c,&provider)
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn ai_chat(message:String,voice:Option<bool>)->AppResult<ai::ChatResponse>{
    tauri::async_runtime::spawn_blocking(move||{
        let c=ai_db()?;ai::chat(&c,message,voice.unwrap_or(false))
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
fn ai_history(db:tauri::State<'_,Database>)->AppResult<Vec<serde_json::Value>>{with_db(db,|c|ai::history(c))}
#[tauri::command]
fn ai_search(db:tauri::State<'_,Database>,query:String)->AppResult<Vec<ai::MemoryHit>>{with_db(db,|c|ai::search(c,&query))}
/// Keep PCM/WAV and local STT entirely inside the native Rust process.
/// The WebView receives only UTF-8 text, never audio samples.
#[tauri::command]
async fn warm_local_voice()->AppResult<()> {
    tauri::async_runtime::spawn_blocking(||{
        let c=ai_db()?;ai::warm(&c)
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn capture_local_speech()->AppResult<String> {
    tauri::async_runtime::spawn_blocking(move||{
        let wav=voice_capture::capture()?;
        if wav.is_empty(){return Ok(String::new());}
        let c=ai_db()?;
        ai::transcribe(&c,wav)
    }).await.map_err(|e|e.to_string())?
}

#[derive(serde::Serialize)]
struct VoiceCaptureResult {text:String,confidence:f64,capture_ms:u64,recognition_ms:u64,noise_floor:f64,peak_rms:f64}

/// Detailed recognition diagnostics for a quick offline microphone test and
/// the hands-free conversation. No recorded audio crosses the IPC boundary.
#[tauri::command]
async fn capture_local_speech_detailed(session:Option<u64>,phase:Option<String>)->AppResult<VoiceCaptureResult> {
    tauri::async_runtime::spawn_blocking(move||{
        let c=ai_db()?;
        let sensitivity=c.query_row("SELECT value FROM settings WHERE key='ai_voice_sensitivity'",[],|r|r.get::<_,String>(0)).unwrap_or_else(|_|"normal".into());
        if let Some(id)=session {
            let (captured,transcript,recognition_ms)=ai::capture_stream(&c,id,&sensitivity,phase.as_deref().unwrap_or("dictation"))?;
            return Ok(VoiceCaptureResult{text:transcript.text,confidence:transcript.confidence,capture_ms:captured.capture_ms,recognition_ms,noise_floor:captured.noise_floor,peak_rms:captured.peak_rms});
        }
        let captured=voice_capture::capture_detailed(&sensitivity)?;
        if captured.wav.is_empty(){return Ok(VoiceCaptureResult{text:String::new(),confidence:0.0,
            capture_ms:captured.capture_ms,recognition_ms:0,noise_floor:captured.noise_floor,peak_rms:captured.peak_rms});}
        let started=std::time::Instant::now();
        let transcript=ai::transcribe_detailed(&c,captured.wav)?;
        Ok(VoiceCaptureResult{text:transcript.text,confidence:transcript.confidence,
            capture_ms:captured.capture_ms,recognition_ms:started.elapsed().as_millis() as u64,
            noise_floor:captured.noise_floor,peak_rms:captured.peak_rms})
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
fn open_external(url: String) -> AppResult<()> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) || url.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) || url.len() > 4096 {
        return Err("Only HTTP and HTTPS URLs are allowed".into());
    }
    host_command::command("xdg-open").arg(&url).spawn().map_err(|e|e.to_string())?;
    Ok(())
}
// There are exactly two modes: corner widget, or genuine fullscreen.
fn set_fullscreen_mode(window:&tauri::WebviewWindow,fullscreen:bool)->AppResult<()> {
    WINDOW_TRANSITION.fetch_add(1,Ordering::SeqCst);
    // X11 window manager restores normal geometry itself; do not race it with delayed set_size/set_position.
    window.set_always_on_top(false).map_err(|e|e.to_string())?;
    window.set_fullscreen(fullscreen).map_err(|e|e.to_string())?;
    FULLSCREEN_TARGET.store(fullscreen,Ordering::SeqCst);
    let _=window.emit("rooz-window-mode",fullscreen);
    Ok(())
}

/// Play a locally installed Piper voice without uploading any audio or text.
/// Wait for playback so the microphone doesn't transcribe our own answer.
#[tauri::command]
async fn speak_local(text:String,language:String)->AppResult<()> {
    tauri::async_runtime::spawn_blocking(move||voice_output::speak(text,language))
        .await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn companion_speak(window:tauri::WebviewWindow,text:String,language:String,slow:bool)->AppResult<()> {
 if window.label()!="companion" {return Err("Companion window only".into());}
 if voice_capture::active(){return Err("Stop the active microphone session before companion playback".into());}
 tauri::async_runtime::spawn_blocking(move||voice_output::speak_at(text,language,slow)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn stop_local_speech() {
    // Piper/aplay teardown may require process mutexes. Never run it on the
    // native UI/event thread, particularly while leaving voice assistant mode.
    let _=tauri::async_runtime::spawn_blocking(voice_output::stop).await;
}

#[tauri::command]
fn cancel_native_voice(session:Option<u64>) { if let Some(id)=session {voice_capture::cancel_session(id);}else{voice_capture::cancel();} }
#[tauri::command]
fn begin_voice_session()->u64 {voice_capture::begin()}
#[tauri::command]
fn finish_native_voice(session:u64){voice_capture::finish_session(session);}

#[tauri::command]
fn resize_window(window:tauri::WebviewWindow,width:f64,height:f64)->AppResult<()> {
 if FULLSCREEN_TARGET.load(Ordering::SeqCst)||!width.is_finite()||!height.is_finite(){return Ok(());}
 let w=width.clamp(390.0,2400.0);let h=height.clamp(560.0,1600.0);
 window.set_size(LogicalSize::new(w,h)).map_err(|e|e.to_string())
}

#[tauri::command]
fn window_action(window: tauri::WebviewWindow, action: String) -> AppResult<bool> {
    match action.as_str() {
        "hide" => { hide_rooz(&window); Ok(false) },
        "toggle" => { toggle_visibility(&window); Ok(false) },
        // Compatibility alias: v0.4.2 'expand' is now genuine fullscreen, never centered.
        "expand" => { set_fullscreen_mode(&window, true)?; Ok(true) },
        "fullscreen" => {
            let next = !FULLSCREEN_TARGET.load(Ordering::SeqCst);
            set_fullscreen_mode(&window,next)?;
            Ok(next)
        },
        "compact" => { set_fullscreen_mode(&window,false)?; Ok(false) },
        "anchor"=>{place_bottom_right(&window);Ok(false)},
        "native-frame"|"glass-frame"=>{WINDOW_TRANSITION.fetch_add(1,Ordering::SeqCst);window.set_decorations(action=="native-frame").map_err(|e|e.to_string())?;NATIVE_FRAME.store(action=="native-frame",Ordering::SeqCst);Ok(false)},
        "drag" => { window.start_dragging().map_err(|e|e.to_string())?; Ok(false) },
        "quit" => { std::process::exit(0); },
        _ => Err("Unknown window action".into()),
    }
}

// One reminder per task/date/time until snoozed. The loop is Rust-native, so it
// continues when the WebView is hidden or its JS timers are suspended.
fn check_reminders(app: &tauri::AppHandle) {
    let db = app.state::<Database>();
    let now = Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    let now_ts = now.timestamp();
    let mut to_notify: Vec<String> = Vec::new();
    let mut speak = false;
    let mut chime = true;
    let mut reminder_language = String::from("en");
    if let Ok(c) = db.0.lock() {
        let _ = advance_recurring(&c);
        daily_ledger::ensure_day(&c,now.date_naive());
        speak = c.query_row("SELECT value FROM settings WHERE key='voice'", [], |r|r.get::<_,String>(0))
            .optional().ok().flatten().map(|v|v=="true").unwrap_or(false);
        chime=c.query_row("SELECT value FROM settings WHERE key='reminder_chime'",[],|r|r.get::<_,String>(0))
            .optional().ok().flatten().map(|v|v!="false").unwrap_or(true);
        reminder_language = c.query_row("SELECT value FROM settings WHERE key='language'", [], |r|r.get::<_,String>(0))
            .unwrap_or_else(|_|"en".into());
        if let Ok(mut stmt) = c.prepare("SELECT id,title,due_date,due_time,remind_before,alerted_for,snooze_until FROM tasks WHERE done=0 AND due_time<>'' AND (due_date=?1 OR snooze_until>0)") {
            if let Ok(rows) = stmt.query_map([today.as_str()], |r| {
                Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,
                    r.get::<_,i64>(4)?,r.get::<_,String>(5)?,r.get::<_,i64>(6)?))
            }) {
                for row in rows.flatten() {
                    let (id,title,date,time,early,alerted,snooze) = row;
                    let fingerprint = format!("{date}T{time}");
                    let scheduled = NaiveDateTime::parse_from_str(&format!("{date} {time}"),"%Y-%m-%d %H:%M")
                        .ok().and_then(|dt|Local.from_local_datetime(&dt).earliest()).map(|dt|dt.timestamp());
                    let due = scheduled.map(|ts|ts - early.clamp(0,1440)*60).unwrap_or(i64::MAX);
                    let fire = if snooze>0 { snooze<=now_ts } else { date==today && due<=now_ts && alerted!=fingerprint };
                    if fire {
                        if c.execute("UPDATE tasks SET alerted_for=?1,snooze_until=0 WHERE id=?2",params![fingerprint,id]).is_ok() {
                            to_notify.push(title);
                        }
                    }
                }
            }
        }
        // Reminder claims for routines are independent of task reminders. The
        // UNIQUE key prevents duplicate alerts after sleep, UI close, or restart.
        if let Ok(items) = routines::list(&c) {
            // Also consider tomorrow to honor "15 minutes before" reminders
            // for routines occurring just after midnight.
            for scheduled_date in [now.date_naive(), now.date_naive() + Duration::days(1)] {
                let date_key=scheduled_date.format("%Y-%m-%d").to_string();
                let linked=routines::items(&c).unwrap_or_default();
                for routine in routines::scheduled_roots(&items,&linked,scheduled_date) {
                    if !routine.enabled || routine.due_time.is_empty() ||
                        !routines::occurs_on(routine, scheduled_date) { continue; }
                    let completed: bool = c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM routine_completions WHERE routine_id=?1 AND occurrence_date=?2)",
                        params![routine.id, &date_key], |row|row.get(0)).unwrap_or(false);
                    if completed {continue;}
                    let scheduled = NaiveDateTime::parse_from_str(&format!("{} {}", date_key, routine.due_time), "%Y-%m-%d %H:%M")
                        .ok().and_then(|dt|Local.from_local_datetime(&dt).earliest()).map(|dt|dt.timestamp());
                    if let Some(ts) = scheduled {
                        if ts - routine.remind_before.clamp(0,1440)*60 <= now_ts &&
                            routines::claim_alert(&c, routine.id, &date_key, &routine.due_time) {
                            to_notify.push(format!("{} · {}", routine.title, routine.category));
                        }
                    }
                }
            }
        }
    }
    for title in &to_notify {
        let _=app.emit_to("companion","rooz-companion-reminder",title.clone());
        let _=app.notification().builder().title("Rooz · Reminder").body(title.as_str()).show();
    }
    if chime && !to_notify.is_empty() {thread::spawn(play_reminder_chime);}
    if speak && !to_notify.is_empty() && voice_output::ready(&reminder_language) {
        thread::spawn(move||{
            for title in to_notify {
                let _=voice_output::speak(title,reminder_language.clone());
            }
        });
    }
}

/// Subtle three-note offline reminder, generated in-memory. Does not depend on
/// notification theme sounds, downloaded files, a network service or TTS.
fn play_reminder_chime(){
    let rate=22050_u32;
    let mut samples=Vec::with_capacity(rate as usize*2);
    for (frequency,duration) in [(659.25,0.16),(830.61,0.16),(1046.50,0.34)] {
        let n=(rate as f64*duration) as usize;
        for i in 0..n {
            let t=i as f64/rate as f64;
            let envelope=(t/0.016).min(1.0)*((duration-t)/0.10).clamp(0.0,1.0);
            let tone=((t*frequency*std::f64::consts::TAU).sin()+0.22*(t*frequency*2.0*std::f64::consts::TAU).sin())*envelope;
            samples.extend_from_slice(&((tone*4600.0) as i16).to_le_bytes());
        }
    }
    if let Ok(mut player)=host_command::command("aplay")
        .args(["-q","-t","raw","-f","S16_LE","-c","1","-r","22050","-"])
        .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn(){
        if let Some(mut input)=player.stdin.take(){let _=input.write_all(&samples);}
        let _=player.wait();
    }
}

// Install a KWin 6 script scoped to Rooz for true Wayland bottom-right anchoring.
// Automatic first-launch setup and an explicit repair flag; no other window rules touched.
fn install_kde_anchor()->AppResult<()> {
    if !std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_lowercase().contains("kde") {
        return Err("This installer is only for KDE Plasma 6".into());
    }
    let home=dirs::data_local_dir().ok_or("Could not locate XDG data directory")?;
    let destination=home.join("kwin/scripts/roozanchor");
    // Use KPackage to register the script, not only raw file copying. An old
    // direct-copy installation can exist but remain inactive in KWin.
    let staging=std::env::temp_dir().join(format!("rooz-kwin-install-{}",std::process::id()));
    let code=staging.join("contents/code");
    std::fs::create_dir_all(&code).map_err(|e|e.to_string())?;
    std::fs::write(staging.join("metadata.json"),include_str!("../../packaging/kwin/roozanchor/metadata.json")).map_err(|e|e.to_string())?;
    std::fs::write(code.join("main.js"),include_str!("../../packaging/kwin/roozanchor/contents/code/main.js")).map_err(|e|e.to_string())?;
    let option=if destination.is_dir(){"-u"}else{"-i"};
    let status=host_command::command("kpackagetool6")
        .args(["--type","KWin/Script",option]).arg(&staging)
        .status().map_err(|e|format!("kpackagetool6: {e}"))?;
    let installed=if status.success(){true}else{
        // v0.4.3 sometimes left an unregistered direct-copy directory.
        if destination.is_dir(){std::fs::remove_dir_all(&destination).map_err(|e|e.to_string())?;}
        host_command::command("kpackagetool6")
          .args(["--type","KWin/Script","-i"]).arg(&staging)
          .status().map_err(|e|e.to_string())?.success()
    };
    let _=std::fs::remove_dir_all(&staging);
    if !installed {return Err("kpackagetool6 could not register the Rooz KWin script".into());}
    let status=host_command::command("kwriteconfig6")
      .args(["--file","kwinrc","--group","Plugins","--key","roozanchorEnabled","true"])
      .status().map_err(|e|format!("kwriteconfig6: {e}"))?;
    if !status.success(){return Err("kwriteconfig6 failed".into());}
    let mut reloaded=false;
    for cmd in ["qdbus6","qdbus-qt6","qdbus"] {
        // Unload an old in-memory copy so KWin can re-read the new JS.
        let _=host_command::command(cmd).args(["org.kde.KWin","/Scripting",
            "org.kde.kwin.Scripting.unloadScript","roozanchor"]).output();
        if let Ok(status)=host_command::command(cmd).args(["org.kde.KWin","/KWin","reconfigure"]).status(){
            if status.success(){reloaded=true;break;}
        }
    }
    if !reloaded {eprintln!("Rooz KWin script registered. Log out and back in to activate it.");}
    Ok(())
}

pub fn run() {
    // These fast paths are intentionally available without initializing WebKit,
    // the database, or a running desktop session. They diagnose stale AppImages.
    if std::env::args().any(|arg|arg == "--version") {
        println!("Rooz {} | persistent offline Vosk STT | system-default native audio", env!("CARGO_PKG_VERSION"));
        return;
    }
    if std::env::args().any(|arg|arg == "--mic-test") {
        println!("Testing system default mic. Speak briefly; no audio is uploaded.");
        match voice_capture::capture() {
            Ok(wav) if wav.is_empty()=>println!("Microphone accessible, but speech was not detected. Check input gain and mute status."),
            Ok(wav)=>println!("Captured {} audio bytes locally; microphone is working.",wav.len()),
            Err(error)=>{eprintln!("Microphone test failed: {error}");std::process::exit(1)}
        }
        return;
    }
    if std::env::args().any(|arg|arg == "--audio-check") {
        println!("Rooz {} microphone diagnostics", env!("CARGO_PKG_VERSION"));
        for (program, args) in [
            ("pactl", &["get-default-source"][..]),
            ("pactl", &["info"][..]),
        ] {
            match host_command::command(program).args(args).output() {
                Ok(output) if output.status.success() => {
                    let result=String::from_utf8_lossy(&output.stdout);
                    if args.len() == 1 && args[0] == "info" {
                        for line in result.lines().filter(|l|l.starts_with("Default Source:") || l.starts_with("Server Name:")) {println!("{line}");}
                    } else {print!("Default microphone: {result}");}
                }
                Ok(output) => eprintln!("{program} failed: {}", String::from_utf8_lossy(&output.stderr).trim()),
                Err(error) => eprintln!("{program} unavailable: {error} (install libpulse)"),
            }
        }
        return;
    }
    if std::env::args().any(|arg|arg=="--briefing-check") {
        match ai_db().and_then(|db|iran_briefing::load(&db,true)) {
            Ok(v)=>{println!("{}",serde_json::to_string_pretty(&v).unwrap_or_default());if v["prayers"].is_null()||v["offline"].as_bool()==Some(true)||v["cached_prayers"].as_bool()==Some(true){std::process::exit(2);}},
            Err(e)=>{eprintln!("Time.ir: {e}");std::process::exit(1);}
        }return;
    }
    if std::env::args().any(|arg|arg=="--install-kde-anchor") {
        match install_kde_anchor() {
            Ok(())=>println!("Rooz KWin anchor installed. Restart Rooz to check placement."),
            Err(error)=>{eprintln!("Could not install Rooz KWin anchor: {error}");std::process::exit(1);}
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app,args,_cwd| {
            if args.iter().any(|x|x=="--quit") { voice_capture::cancel();app.exit(0); return; }
            if let Some(w) = app.get_webview_window("main") {
                if args.iter().any(|x|x=="--hide") { hide_rooz(&w); }
                else if args.iter().any(|x|x=="--toggle") { toggle_visibility(&w); }
                else { let _=w.set_always_on_top(false); let _=w.show(); let _=w.set_focus(); if dock_enabled(){place_bottom_right(&w);} let _=w.emit("rooz-window-shown",true); }
                if args.iter().any(|x|x=="--voice") {VOICE_PENDING.store(true,Ordering::Relaxed);let _=app.emit("rooz-navigate","voice");}
                else if args.iter().any(|x|x=="--ai") {let _=app.emit("rooz-navigate","ai");}
                else if let Some(section)=args.iter().find(|x|x.starts_with("--section=")){let _=app.emit("rooz-navigate",section.trim_start_matches("--section="));}
                if args.iter().any(|x|x=="--fullscreen") {let _=window_action(w.clone(),"fullscreen".into());}
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![microphone_sources,import_iran_page,bootstrap,daily_stats,prepare_resize,toggle_companion,companion_step,companion_open,companion_speak,save_task,toggle_task,carry_overdue,apply_day_plan,log_focus_session,delete_task,reorder_tasks,save_note,delete_note,save_setting,snooze_task,save_routine,complete_routine,toggle_routine_item,set_routine_enabled,delete_routine,undo_routine,save_routine_plan,window_action,resize_window,warm_local_voice,capture_local_speech,capture_local_speech_detailed,cancel_native_voice,begin_voice_session,finish_native_voice,speak_local,stop_local_speech,save_export,backup_database,import_backup,open_external,ai_status,iran_daily_briefing,ai_set_key,ai_models,ai_chat,ai_history,ai_search,take_voice_pending])
        .setup(|app| {
            use tauri::{menu::{Menu,MenuItem},tray::{TrayIconBuilder,TrayIconEvent,MouseButton,MouseButtonState}};
            if std::env::args().any(|a|a=="--voice") {VOICE_PENDING.store(true,Ordering::Relaxed);}
            let conn = open_db()?;
            // v0.5.4 forced the native frame; restore the original glass design once.
            conn.execute_batch("BEGIN; INSERT INTO settings(key,value) SELECT 'window_frame','glass' WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key='window_frame_v056') ON CONFLICT(key) DO UPDATE SET value='glass'; INSERT OR IGNORE INTO settings(key,value) VALUES('window_frame_v056','true'); COMMIT;")?;
            let native_frame=network::setting(&conn,"window_frame","glass")=="native";
            let fa=conn.query_row("SELECT value FROM settings WHERE key='language'",[],|r|r.get::<_,String>(0)).unwrap_or_default()=="fa";
            app.manage(Database(Mutex::new(conn)));
            // KDE's compositor owns window positioning on Wayland and can
            // correct X11/XWayland placement as well. Register or upgrade the
            // script before the first show when it is absent or outdated. Do not assume "file exists" means
            // "KWin loaded it"; explicit --install-kde-anchor repairs activation.
            if std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_lowercase().contains("kde") {
                let installed=dirs::data_local_dir().map(|p|
                    std::fs::read_to_string(p.join("kwin/scripts/roozanchor/contents/code/main.js"))
                    .ok().as_deref()==Some(include_str!("../../packaging/kwin/roozanchor/contents/code/main.js"))
                ).unwrap_or(false);
                if !installed {
                    if let Err(error)=install_kde_anchor(){eprintln!("Rooz KWin anchor installation failed: {error}");}
                }
            }
            // KDE StatusNotifier menus on Linux cannot reliably distinguish left/right
            // clicks in Tauri 2. Keep direct navigation in menu and provide a global
            // keyboard launcher (rooz --voice / --section=routines).
            let items:Vec<(&str,&str)> = vec![
                ("show","Open Rooz"),("today","Today"),("tomorrow","Tomorrow"),
                ("routines","Routines & plans"),("calendar","Calendar"),("briefing","Iran daily briefing · قم"),("new-task","Quick add task"),("notes","Notes"),("focus","Focus timer"),("new-note","New note"),
                ("ai","AI assistant"),("voice","Voice assistant"),("insights","Daily statistics"),("companion","Toggle desktop companion"),
                ("fullscreen","Toggle fullscreen"),("anchor","Move to bottom-right"),("hide","Hide Rooz"),("settings","Preferences"),("quit","Quit completely")
            ];
            let persian=["باز کردن روز","امروز","فردا","روتین‌ها و برنامه‌ها","تقویم","گزارش ایران و قم","افزودن سریع کار","یادداشت‌ها","تمرکز","یادداشت جدید","دستیار هوشمند","دستیار صوتی","آمار روزانه","همراه رومیزی","تمام‌صفحه","انتقال به پایین راست","پنهان کردن","تنظیمات","خروج کامل"];
            let entries=items.iter().enumerate().map(|(i,(id,label))|MenuItem::with_id(app,*id,if fa{persian[i]}else{*label},true,None::<&str>)).collect::<Result<Vec<_>,_>>()?;
            let refs:Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>>=entries.iter().map(|item|item as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
            let menu=Menu::with_items(app,&refs)?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("Rooz · Planner, routines & AI")
                .on_menu_event(|app,event| {
                    match event.id.as_ref() {
                        "quit"=>{voice_capture::cancel();app.exit(0)},
                        "companion"=>{let _=toggle_companion(app.clone());},
                        "hide"=>if let Some(w)=app.get_webview_window("main"){hide_rooz(&w);},
                        "anchor"=>if let Some(w)=app.get_webview_window("main"){place_bottom_right(&w);},
                        "show"=>if let Some(w)=app.get_webview_window("main") {let _=w.set_always_on_top(false);let _=w.show();let _=w.set_focus();if dock_enabled(){place_bottom_right(&w);}let _=w.emit("rooz-window-shown",true);},
                        "fullscreen"=>if let Some(w)=app.get_webview_window("main") {let _=w.show();let _=window_action(w,"fullscreen".into());},
                        name=>{if let Some(w)=app.get_webview_window("main") {let _=w.set_always_on_top(false);let _=w.show();let _=w.set_focus(); if !FULLSCREEN_TARGET.load(Ordering::SeqCst)&&dock_enabled(){place_bottom_right(&w);}let _=w.emit("rooz-window-shown",true);}let _=app.emit("rooz-navigate",name.to_owned());}
                    }
                })
                .on_tray_icon_event(|tray,event| {
                    if let TrayIconEvent::Click {button:MouseButton::Left,button_state:MouseButtonState::Up,..}=event {
                        if let Some(w)=tray.app_handle().get_webview_window("main") {toggle_visibility(&w);}
                    }
                });
            if let Some(icon)=app.default_window_icon() { tray = tray.icon(icon.clone()); }
            tray.build(app)?;
            if let Some(window)=app.get_webview_window("main") {
                let _=window.set_decorations(native_frame);
                // Explicit title marker prevents the bundled KWin helper competing on X11.
                let x11=std::env::var("XDG_SESSION_TYPE").unwrap_or_default().eq_ignore_ascii_case("x11");
                if x11 {let _=window.set_title("Rooz — Daily Companion [X11]");} else if !dock_enabled(){let _=window.set_title("Rooz — Daily Companion [free]");}
                NATIVE_FRAME.store(native_frame,Ordering::SeqCst);
                if !std::env::args().any(|a|a=="--background"||a=="--hide") {
                    if dock_enabled(){place_bottom_right(&window);}
                    let _=window.show();
                }
            }
            let handle = app.handle().clone();
            thread::spawn(move || loop { check_reminders(&handle); thread::sleep(Sleep::from_secs(20)); });
            Ok(())
        })
        .on_window_event(|window,event| {
            if let tauri::WindowEvent::CloseRequested {api,..}=event {
                api.prevent_close();
                if window.label()=="companion" {let _=window.hide();let _=window.emit("rooz-companion-visibility",false);return;}
                voice_capture::cancel();let _=window.emit("rooz-window-hidden",true);
                let _=window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("Rooz could not start");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dates_parse() {
        assert!(NaiveDate::parse_from_str("2026-11-14","%Y-%m-%d").is_ok());
        assert!(NaiveDateTime::parse_from_str("2026-11-14 14:30","%Y-%m-%d %H:%M").is_ok());
    }
}
