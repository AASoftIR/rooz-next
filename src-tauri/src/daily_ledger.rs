use chrono::{Datelike,Local,NaiveDate};
use rusqlite::{Connection,params};
use serde_json::{Value,json};
use std::collections::{HashSet,HashMap};
use crate::{routines,AppResult};

pub(crate) fn init(db:&Connection)->rusqlite::Result<()> { db.execute_batch(include_str!("daily_ledger.sql")) }

// Only current observed days are saved; no fabricated missed days when the app was offline.
pub(crate) fn record(db:&Connection)->AppResult<()> {
 let now=Local::now();let day=now.date_naive();let date=day.to_string();
 let plans=routines::list(db)?;let items=routines::items(db)?;
 let roots=routines::scheduled_roots(&plans,&items,day);
 let enabled:HashSet<_>=plans.iter().filter(|r|r.enabled).map(|r|r.id).collect();
 let mut by_parent:HashMap<i64,Vec<&routines::RoutineItem>>=HashMap::new();
 for item in &items{by_parent.entry(item.routine_id).or_default().push(item);}
 let mut seen=HashSet::new();let mut visited=HashSet::new();let mut todo=roots.iter().map(|r|r.id).collect::<Vec<_>>();
 let bit=1_i64<<day.weekday().num_days_from_monday();
 let mut details=Vec::new();let mut tasks_total=0;let mut tasks_done=0;let mut routines_done=0;let mut items_total=0;let mut items_done=0;
 let mut tasks=db.prepare("SELECT title,category,done FROM tasks WHERE due_date=?1 ORDER BY position,id").map_err(|e|e.to_string())?;
 let rows=tasks.query_map([&date],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?))).map_err(|e|e.to_string())?;
 for row in rows{let (title,category,done)=row.map_err(|e|e.to_string())?;tasks_total+=1;if done{tasks_done+=1;}details.push(json!({"title":title,"category":category,"kind":"task","done":done}));}
 let checked=|table:&str,column:&str|->AppResult<HashSet<i64>>{let mut st=db.prepare(&format!("SELECT {column} FROM {table} WHERE occurrence_date=?1")).map_err(|e|e.to_string())?;let rows=st.query_map([&date],|r|r.get(0)).map_err(|e|e.to_string())?;rows.collect::<rusqlite::Result<HashSet<_>>>().map_err(|e|e.to_string())};
 let completed=checked("routine_completions","routine_id")?;let steps=checked("routine_item_completions","item_id")?;
 for r in &roots{let done=completed.contains(&r.id);if done{routines_done+=1;}details.push(json!({"title":r.title,"category":r.category,"kind":"routine","done":done}));}
 let categories:HashMap<_,_>=plans.iter().map(|r|(r.id,r.category.as_str())).collect();
 while let Some(id)=todo.pop(){if !visited.insert(id){continue;}if let Some(list)=by_parent.get(&id){for item in list{if item.weekdays_mask&bit==0||!seen.insert(item.id){continue;}if let Some(child)=item.linked_routine_id{if enabled.contains(&child){todo.push(child);}continue;}let done=steps.contains(&item.id);items_total+=1;if done{items_done+=1;}details.push(json!({"title":item.title,"category":categories.get(&id).copied().unwrap_or(""),"kind":"step","done":done}));}}}
 let focus_seconds:i64=db.query_row("SELECT COALESCE(SUM(duration_seconds),0) FROM focus_sessions WHERE date(completed_at,'unixepoch','localtime')=?1",[&date],|r|r.get(0)).map_err(|e|e.to_string())?;
 let actions:i64=db.query_row("SELECT COUNT(*) FROM daily_actions WHERE day=?1",[&date],|r|r.get(0)).map_err(|e|e.to_string())?;
 let payload=json!({"date":date,"tasks_total":tasks_total,"tasks_done":tasks_done,"routines_total":roots.len(),"routines_done":routines_done,"items_total":items_total,"items_done":items_done,"focus_seconds":focus_seconds,"actions":actions,"details":details}).to_string();
 db.execute("INSERT INTO daily_ledger(date,payload,observed_at) VALUES(?1,?2,?3) ON CONFLICT(date) DO UPDATE SET payload=excluded.payload,observed_at=excluded.observed_at WHERE daily_ledger.payload<>excluded.payload",params![day.to_string(),payload,now.timestamp()]).map_err(|e|e.to_string())?;Ok(())
}
pub(crate) fn history(db:&Connection)->AppResult<Vec<Value>>{
 record(db)?;let mut stmt=db.prepare("SELECT payload FROM daily_ledger ORDER BY date DESC LIMIT 90").map_err(|e|e.to_string())?;
 let rows=stmt.query_map([],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
 let mut out=Vec::new();let mut events=db.prepare("SELECT kind,title,at,occurrence FROM daily_actions WHERE day=?1 ORDER BY id DESC LIMIT 40").map_err(|e|e.to_string())?;
 for row in rows{let raw=row.map_err(|e|e.to_string())?;let mut v:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;let date=v["date"].as_str().unwrap_or("").to_owned();let count:i64=db.query_row("SELECT COUNT(*) FROM daily_actions WHERE day=?1",[&date],|r|r.get(0)).map_err(|e|e.to_string())?;v["actions"]=json!(count);let recent=events.query_map([&date],|r|Ok(json!({"kind":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?,"occurrence":r.get::<_,String>(3)?}))).map_err(|e|e.to_string())?.collect::<rusqlite::Result<Vec<Value>>>().map_err(|e|e.to_string())?;v["events"]=json!(recent);out.push(v);}Ok(out)
}
pub(crate) fn ensure_day(db:&Connection,day:NaiveDate){let exists=db.query_row("SELECT EXISTS(SELECT 1 FROM daily_ledger WHERE date=?1)",[day.to_string()],|r|r.get::<_,bool>(0)).unwrap_or(false);if !exists{let _=record(db);}}
