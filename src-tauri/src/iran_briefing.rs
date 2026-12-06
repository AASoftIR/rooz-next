//! Read-only Iran daily briefing. Never trust unlabelled prayer times.
use chrono::{FixedOffset, Utc, NaiveTime};
use serde_json::{Value,json};
use serde::Deserialize;
use reqwest::blocking::{Client,Response};
use std::{io::Read,time::Duration,sync::{Mutex,OnceLock}};
const SITE:&str="https://www.time.ir/";
const MAX_BODY:u64=5_000_000;
const PRAYERS:[&str;6]=["azan_morning","sunrise","azan_noon","sunset","azan_night","mid_night"];
static LOCK:OnceLock<Mutex<()>>=OnceLock::new();
fn iran_day()->chrono::NaiveDate {Utc::now().with_timezone(&FixedOffset::east_opt(12600).unwrap()).date_naive()}
fn ymd(v:&Value)->Option<String>{Some(format!("{:04}-{:02}-{:02}",v.get("year")?.as_i64()?,v.get("month")?.as_i64()?,v.get("day")?.as_i64()?))}
fn valid_prayers(v:&Value,day:(i32,u32,u32))->bool{
 v.get("city_id").and_then(Value::as_i64)==Some(234) && v.get("city_title").and_then(Value::as_str)==Some("قم") &&
 v.get("year").and_then(Value::as_i64)==Some(day.0 as i64) && v.get("month").and_then(Value::as_u64)==Some(day.1 as u64) && v.get("day").and_then(Value::as_u64)==Some(day.2 as u64) &&
 PRAYERS.iter().all(|k|v.get(*k).and_then(Value::as_str).and_then(|s|NaiveTime::parse_from_str(s,"%H:%M").ok()).is_some())
}
fn property(text:&str,key:&str)->Option<Value>{
 let needle=format!("\"{key}\":");
 for (i,_) in text.match_indices(needle.as_str()){let mut d=serde_json::Deserializer::from_str(&text[i+needle.len()..]);if let Ok(v)=Value::deserialize(&mut d){if v.is_object()||v.is_array(){return Some(v)}}}
 None
}
fn flight_text(html:&str)->String{
 let mut out=String::new();
 for part in html.split("self.__next_f.push(").skip(1){
  if let Some((raw,_))=part.split_once("</script>"){
   if let Some(raw)=raw.trim_end().strip_suffix(')'){
    if let Ok(v)=serde_json::from_str::<Value>(raw){if let Some(s)=v.get(1).and_then(Value::as_str){out.push_str(s);out.push('\n');}}
   }
  }
 }
 out
}
fn parse_home(html:&str,day:chrono::NaiveDate)->Result<Value,String>{
 let text=flight_text(html);let date=property(&text,"currentDateTime").ok_or("Time.ir date data missing")?;
 let expected=day.format("%Y-%m-%d").to_string();let jalali=crate::calendar::to_jalali(day);
 if ymd(&date["gregorian"]).as_deref()!=Some(expected.as_str()) || ymd(&date["jalali"])!=Some(format!("{:04}-{:02}-{:02}",jalali.0,jalali.1,jalali.2)){return Err("Time.ir returned an outdated or inconsistent date".into())}
 let events=property(&text,"event_list").and_then(|v|v.as_array().cloned()).map(|list|list.iter().filter(|e|e["jalali_year"].as_i64()==Some(jalali.0 as i64)&&e["jalali_month"].as_u64()==Some(jalali.1 as u64)&&e["jalali_day"].as_u64()==Some(jalali.2 as u64)).filter_map(|e|e["title"].as_str().map(|title|json!({"title":title,"holiday":e["is_holiday"].as_bool().unwrap_or(false)}))).take(30).collect::<Vec<_>>());
 let prayer=property(&text,"defaultEphemeris").filter(|v|valid_prayers(v,jalali));
 Ok(json!({"date":expected,"jalali":ymd(&date["jalali"]),"hijri":ymd(&date["hijri"]),"weekday":date["jalali"]["day_title"],"sign":date["astrological_sign"],"events":events,"prayers":prayer,"city":"قم","source":SITE,"fetched_at":Utc::now().timestamp(),"cached":false}))
}
fn body(response:Response)->Result<String,String>{let mut bytes=Vec::new();response.error_for_status().map_err(|e|e.to_string())?.take(MAX_BODY+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;if bytes.len() as u64>MAX_BODY{return Err("Time.ir response too large".into())}String::from_utf8(bytes).map_err(|e|e.to_string())}
fn deployment_id(html:&str)->&str{html.split_once("data-dpl-id=\"").and_then(|(_,rest)|rest.split_once('"').map(|(id,_)|id)).filter(|s|!s.is_empty()&&s.len()<80&&s.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_')).unwrap_or("time-20261022-01")}
fn qom(client:&Client,day:(i32,u32,u32),deployment:&str)->Result<Value,String>{
 // Public read-only Next.js action used by the city picker, observed for deployment time-20261022-01.
 // See docs/RESEARCH-v0.5.0.md. If upstream rotates it, fail closed, never use another city.
 let args=json!([{"cityId":234,"timeBase":0,"currentYear":day.0,"currentMonth":day.1,"currentDay":day.2},"fa"]);
 let raw=body(client.post(SITE).header("Origin","https://www.time.ir").header("Referer",SITE).header("Accept","text/x-component").header("Content-Type","text/plain;charset=UTF-8").header("next-action","7f1e44efdf5519d461a4303c36a7a260d7e450a023").header("x-deployment-id",deployment).header("next-router-state-tree","%5B%22%22%2C%7B%22children%22%3A%5B%5B%22locale%22%2C%22fa%22%2C%22d%22%2Cnull%5D%2C%7B%22children%22%3A%5B%22__PAGE__%22%2C%7B%7D%2Cnull%2Cnull%2C4096%5D%7D%2Cnull%2Cnull%2C4096%5D%7D%2Cnull%2Cnull%2C4112%5D").body(args.to_string()).send().map_err(|e|e.to_string())?)?;
 for line in raw.lines(){if let Some((_,s))=line.split_once(':'){if let Ok(v)=serde_json::from_str::<Value>(s){if v["status_code"].as_i64()==Some(200)&&valid_prayers(&v["data"],day){return Ok(v["data"].clone())}}}}
 Err("Time.ir did not return verified Qom times".into())
}
pub(crate) fn load(db:&rusqlite::Connection,force:bool)->Result<Value,String>{
 let _guard=LOCK.get_or_init(||Mutex::new(())).lock().map_err(|_|"Briefing lock unavailable")?;
 let day=iran_day();let date=day.format("%Y-%m-%d").to_string();
 let path=crate::data_path().with_file_name("iran-briefing.json");
 let cache=std::fs::read(&path).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).filter(|v|v["date"].as_str()==Some(date.as_str()));
 let cache=cache.map(|mut v|{if !valid_prayers(&v["prayers"],crate::calendar::to_jalali(day)){v["prayers"]=Value::Null;}v});
 if !force {if let Some(mut v)=cache.clone(){let age=Utc::now().timestamp()-v["fetched_at"].as_i64().unwrap_or(0);if (0..(if v["prayers"].is_null(){60}else{21600})).contains(&age){v["cached"]=json!(true);return Ok(v)}}}
 let fetch=||->Result<Value,String>{
  let mut builder=Client::builder().connect_timeout(Duration::from_secs(4)).timeout(Duration::from_secs(9)).redirect(reqwest::redirect::Policy::none()).user_agent("Rooz/0.5.0");
  let setting=|key:&str,default:&str|db.query_row("SELECT value FROM settings WHERE key=?1",[key],|r|r.get::<_,String>(0)).unwrap_or_else(|_|default.into());
  if setting("ai_proxy_enabled","false")=="true" {let proxy=setting("ai_proxy_url","socks5h://127.0.0.1:10808");builder=builder.proxy(reqwest::Proxy::all(proxy).map_err(|e|e.to_string())?);}
  let client=builder.build().map_err(|e|e.to_string())?;
  let html=body(client.get(SITE).header("Accept-Language","fa-IR,fa;q=0.9").header("Cache-Control","no-cache").send().map_err(|e|e.to_string())?)?;
  let mut v=parse_home(&html,day)?;
  if v["prayers"].is_null(){match qom(&client,crate::calendar::to_jalali(day),deployment_id(&html)){Ok(p)=>v["prayers"]=p,Err(_)=>v["prayer_error"]=json!(true)}}
  if v["prayers"].is_null(){if let Some(previous)=cache.as_ref(){if valid_prayers(&previous["prayers"],crate::calendar::to_jalali(day)){v["prayers"]=previous["prayers"].clone();v["cached_prayers"]=json!(true);}}}
  if iran_day()!=day{return Err("Iran date changed; refresh briefing".into())}
  if let Some(parent)=path.parent(){let _=std::fs::create_dir_all(parent);}
  let tmp=path.with_extension("tmp");if std::fs::write(&tmp,v.to_string()).is_ok(){let _=std::fs::rename(tmp,&path);}
  Ok(v)
 };
 match fetch(){Ok(v)=>Ok(v),Err(e)=>{if let Some(mut v)=cache{v["cached"]=json!(true);v["offline"]=json!(true);Ok(v)}else{Err(e)}}}
}
#[cfg(test)]mod tests{use super::*;#[test]fn verified_fixture(){let html=include_str!("../../tests/fixtures/timeir-qom.html");let d=chrono::NaiveDate::from_ymd_opt(2026,12,2).unwrap();let v=parse_home(html,d).unwrap();assert_eq!(v["prayers"]["azan_morning"],"05:27");assert_eq!(v["hijri"],"1448-06-22");assert_eq!(v["events"],json!([]));assert!(parse_home(html,d.succ_opt().unwrap()).is_err());let wrong=html.replace("234","1");assert!(parse_home(&wrong,d).unwrap()["prayers"].is_null());}}
