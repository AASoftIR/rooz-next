//! Read-only Iran daily briefing. Never trust unlabelled prayer times.
use chrono::{FixedOffset, Utc, NaiveTime};
use serde_json::{Value,json};
use serde::Deserialize;
use reqwest::blocking::{Client,Response};
use std::{io::Read,time::{Duration,Instant},sync::{Mutex,OnceLock}};
use crate::network;
use regex::Regex;
const SITE:&str="https://www.time.ir/";
const MAX_BODY:u64=5_000_000;
#[derive(Clone,Debug)]
pub(crate) struct City {id:i64,province_id:i64,title:String,province:String}
pub(crate) fn city_by_id(id:i64)->Option<City>{
 let catalog:Value=serde_json::from_str(include_str!("../../web/timeir-catalog.json")).ok()?;
 for p in catalog.as_array()?{for c in p["cities"].as_array()?{if c["id"].as_i64()==Some(id){return Some(City{id,province_id:p["id"].as_i64()?,title:c["title"].as_str()?.into(),province:p["title"].as_str()?.into()})}}}None
}
fn selected_city(db:&rusqlite::Connection)->Result<City,String>{city_by_id(network::setting(db,"iran_city_id","234").parse().unwrap_or(-1)).ok_or("Unknown city in Time.ir catalog".into())}
fn qom_city()->City{city_by_id(234).expect("Qom fixture missing")}
const PRAYERS:[&str;6]=["azan_morning","sunrise","azan_noon","sunset","azan_night","mid_night"];
static LOCK:OnceLock<Mutex<()>>=OnceLock::new();
fn iran_day()->chrono::NaiveDate {Utc::now().with_timezone(&FixedOffset::east_opt(12600).unwrap()).date_naive()}
fn ymd(v:&Value)->Option<String>{Some(format!("{:04}-{:02}-{:02}",v.get("year")?.as_i64()?,v.get("month")?.as_i64()?,v.get("day")?.as_i64()?))}
fn normalize_times(v:&mut Value){
 for k in PRAYERS {if let Some(raw)=v[k].as_str(){let raw=raw.chars().map(|c|match c{'۰'..='۹'=>char::from(b'0'+(c as u32-'۰' as u32) as u8),'٠'..='٩'=>char::from(b'0'+(c as u32-'٠' as u32) as u8),_=>c}).collect::<String>();if let Some((h,m))=raw.trim().split_once(':'){if let (Ok(h),Ok(m))=(h.parse::<u32>(),m.parse::<u32>()){if let Some(t)=NaiveTime::from_hms_opt(h,m,0){v[k]=json!(t.format("%H:%M").to_string());}}}}}
}
fn valid_prayers_for(v:&Value,day:(i32,u32,u32),city:&City)->bool{
 v.get("city_id").and_then(Value::as_i64)==Some(city.id) && v.get("city_title").and_then(Value::as_str)==Some(city.title.as_str()) && v.get("province_id").and_then(Value::as_i64)==Some(city.province_id) &&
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
 // Deserialize the array at the call site; do not depend on exact closing
 // script formatting, semicolons or Flight rows split across script tags.
 for part in html.split("self.__next_f.push(").skip(1){let mut stream=serde_json::Deserializer::from_str(part);if let Ok(v)=Value::deserialize(&mut stream){if let Some(s)=v.get(1).and_then(Value::as_str){out.push_str(s);}}}
 out
}
fn parse_home_for(html:&str,day:chrono::NaiveDate,city:&City)->Result<Value,String>{
 let text=flight_text(html);let date=property(&text,"currentDateTime").ok_or("Time.ir date data missing")?;
 let expected=day.format("%Y-%m-%d").to_string();let jalali=crate::calendar::to_jalali(day);
 if ymd(&date["gregorian"]).as_deref()!=Some(expected.as_str()) || ymd(&date["jalali"])!=Some(format!("{:04}-{:02}-{:02}",jalali.0,jalali.1,jalali.2)){return Err("Time.ir returned an outdated or inconsistent date".into())}
 let events=property(&text,"event_list").and_then(|v|v.as_array().cloned()).map(|list|list.iter().filter(|e|e["jalali_year"].as_i64()==Some(jalali.0 as i64)&&e["jalali_month"].as_u64()==Some(jalali.1 as u64)&&e["jalali_day"].as_u64()==Some(jalali.2 as u64)).filter_map(|e|e["title"].as_str().map(|title|json!({"title":title,"holiday":e["is_holiday"].as_bool().unwrap_or(false)}))).take(30).collect::<Vec<_>>());
 let upcoming=property(&text,"event_list").and_then(|v|v.as_array().cloned()).map(|list|list.iter().filter_map(|e|{
  let year=e["jalali_year"].as_i64()? as i32;let month=e["jalali_month"].as_u64()? as u32;let date=e["jalali_day"].as_u64()? as u32;
  if year!=jalali.0||month!=jalali.1||date<jalali.2||date>31{return None}let title=e["title"].as_str()?;
  let g=chrono::NaiveDate::from_ymd_opt(e["gregorian_year"].as_i64()? as i32,e["gregorian_month"].as_u64()? as u32,e["gregorian_day"].as_u64()? as u32)?;
  if crate::calendar::to_jalali(g)!=(year,month,date){return None}
  Some(json!({"jalali":format!("{year:04}-{month:02}-{date:02}"),"date":g.format("%Y-%m-%d").to_string(),"title":title,"holiday":e["is_holiday"].as_bool().unwrap_or(false)}))
 }).take(100).collect::<Vec<_>>());
 let prayer=property(&text,"defaultEphemeris").map(|mut v|{normalize_times(&mut v);v}).filter(|v|valid_prayers_for(v,jalali,city));
 Ok(json!({"date":expected,"jalali":ymd(&date["jalali"]),"hijri":ymd(&date["hijri"]),"weekday":date["jalali"]["day_title"],"sign":date["astrological_sign"],"events":events,"upcoming":upcoming,"prayers":prayer,"city":city.title,"city_id":city.id,"province_id":city.province_id,"province":city.province,"source":SITE,"fetched_at":Utc::now().timestamp(),"cached":false}))
}
fn body(response:Response)->Result<String,String>{if !response.status().is_success(){return Err(format!("Time.ir HTTP {}",response.status().as_u16()))}let mut bytes=Vec::new();response.take(MAX_BODY+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;if bytes.len() as u64>MAX_BODY{return Err("Time.ir response too large".into())}String::from_utf8(bytes).map_err(|e|e.to_string())}
fn deployment_id(html:&str)->&str{html.split_once("data-dpl-id=\"").and_then(|(_,rest)|rest.split_once('"').map(|(id,_)|id)).filter(|s|!s.is_empty()&&s.len()<80&&s.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_')).unwrap_or("time-20261022-01")}
fn city_request(client:&Client,day:(i32,u32,u32),deployment:&str,action:&str,city:&City)->Result<Value,String>{
 // Public read-only Next.js action used by the city picker, observed for deployment time-20261022-01.
 // See docs/RESEARCH-v0.5.0.md. If upstream rotates it, fail closed, never use another city.
 let args=json!([{"cityId":city.id,"timeBase":0,"currentYear":day.0,"currentMonth":day.1,"currentDay":day.2},"fa"]);
 let raw=body(client.post(SITE).header("Origin","https://www.time.ir").header("Referer",SITE).header("Accept-Encoding","identity").header("Accept","text/x-component").header("Content-Type","text/plain;charset=UTF-8").header("next-action",action).header("sec-fetch-site","same-origin").header("sec-fetch-mode","cors").header("sec-fetch-dest","empty").header("Accept-Language","fa-IR,fa;q=0.9").header("x-deployment-id",deployment).header("next-router-state-tree","%5B%22%22%2C%7B%22children%22%3A%5B%5B%22locale%22%2C%22fa%22%2C%22d%22%2Cnull%5D%2C%7B%22children%22%3A%5B%22__PAGE__%22%2C%7B%7D%2Cnull%2Cnull%2C4096%5D%7D%2Cnull%2Cnull%2C4096%5D%7D%2Cnull%2Cnull%2C4112%5D").body(args.to_string()).send().map_err(|e|e.to_string())?)?;
 parse_city(&raw,day,city)
}
const DEFAULT_ACTION:&str="7f1e44efdf5519d461a4303c36a7a260d7e450a023";
// A Flight response can contain length-prefixed text rows and JSON references.
fn flight_rows(raw:&str)->std::collections::HashMap<String,Value>{
 let mut rows=std::collections::HashMap::new();let bytes=raw.as_bytes();let mut i=0;
 while i<bytes.len(){if bytes[i]==b'\n'||bytes[i]==b'\r'{i+=1;continue}let start=i;
  while i<bytes.len()&&bytes[i].is_ascii_alphanumeric(){i+=1;}
  if i==start||bytes.get(i)!=Some(&b':'){i=start+1;while i<bytes.len()&&bytes[i]!=b'\n'{i+=1;}continue}
  let id=&raw[start..i];i+=1;
  if bytes.get(i)==Some(&b'T'){let nstart=i+1;i=nstart;while i<bytes.len()&&bytes[i].is_ascii_hexdigit(){i+=1;}if bytes.get(i)==Some(&b','){if let Ok(n)=usize::from_str_radix(&raw[nstart..i],16){i+=1;if let Some(end)=i.checked_add(n).filter(|e|*e<=bytes.len()){rows.insert(id.into(),json!(String::from_utf8_lossy(&bytes[i..end]).into_owned()));i=end;continue}}}}
  let start=i;while i<bytes.len()&&bytes[i]!=b'\n'{i+=1;}if let Ok(v)=serde_json::from_slice::<Value>(&bytes[start..i]){rows.insert(id.into(),v);}
 }rows
}
fn resolve<'a>(mut v:&'a Value,rows:&'a std::collections::HashMap<String,Value>)->&'a Value{
 // Only dereference the requested row; never recursively expand arbitrary trees.
 for _ in 0..8{let Some(id)=v.as_str().and_then(|s|s.strip_prefix('$')).map(|s|s.trim_start_matches('@')) else{break};let Some(next)=rows.get(id)else{break};v=next;}v
}
fn parse_city(raw:&str,day:(i32,u32,u32),city:&City)->Result<Value,String>{
 let rows=flight_rows(raw);
 let direct=serde_json::from_str::<Value>(raw).ok();
 // A successful result may be referenced by row 0, nested in another row,
 // or follow an unrelated action envelope. Validate every candidate independently.
 let mut roots:Vec<&Value>=Vec::new();
 if let Some(v)=rows.get("0").and_then(|v|v.get("a")){roots.push(resolve(v,&rows));}
 if let Some(v)=rows.get("1"){roots.push(resolve(v,&rows));}
 roots.extend(rows.values());if let Some(v)=direct.as_ref(){roots.push(v);}
 let mut saw_action=false;let mut saw_success=false;
 for root in roots{
  if root.get("data").is_none(){continue} saw_action=true;
  if root["status_code"].as_i64()!=Some(200){continue} saw_success=true;
  let mut data=resolve(&root["data"],&rows).clone();
  if let Some(obj)=data.as_object_mut(){for (_,field) in obj.iter_mut(){if field.is_string(){*field=resolve(field,&rows).clone();}}}
  normalize_times(&mut data);
  if valid_prayers_for(&data,day,city){return Ok(data)}
 }
 Err(if !saw_action{"Time.ir parse: action result missing (site protocol may have changed)"}else if !saw_success{"Time.ir action: server returned no successful timetable"}else{"Time.ir validation: response has no matching city/date/six times"}.into())
}
fn find_action(script:&str)->Option<String>{
 // Minified Next.js calls can use imported aliases and nested parentheses.
 // Match the named export within the same short call, not just an arbitrary hash.
 let pattern=Regex::new(r#"["']([a-f0-9]{40,64})["']\s*,[^"';\n]{0,240}?["']fetchEphemerisByCityAction["']"#).ok()?;
 for cap in pattern.captures_iter(script){let whole=cap.get(0)?.as_str();if whole.matches('"').count()+whole.matches('\'').count()==4{return Some(cap.get(1)?.as_str().into())}}
 None
}
static ACTION_CACHE:OnceLock<Mutex<Option<(String,String)>>> = OnceLock::new();
fn known_action(deploy:&str)->String{ACTION_CACHE.get_or_init(||Mutex::new(None)).lock().ok().and_then(|c|c.as_ref().filter(|(d,_)|d==deploy).map(|(_,a)|a.clone())).unwrap_or_else(||DEFAULT_ACTION.into())}
fn discover(client:&Client,html:&str,deploy:&str)->Result<String,String>{
 let pattern=Regex::new(r"/_next/static/chunks/[A-Za-z0-9_-]+\.js").map_err(|_|"Script discovery initialization failed")?;
 let mut paths=Vec::new();for m in pattern.find_iter(html){if !paths.contains(&m.as_str()){paths.push(m.as_str());}}
 // Bounded parallel downloads of same-origin public scripts only. Do not execute JS.
 let deadline=Instant::now()+Duration::from_secs(20);
 for group in paths.chunks(4).take(8){if Instant::now()>=deadline{break}let result=std::thread::scope(|scope|{
   let handles=group.iter().map(|path|scope.spawn(move||{let url=format!("https://www.time.ir{path}?dpl={deploy}");let res=client.get(url).timeout(Duration::from_secs(3)).send().ok()?;let js=body(res).ok()?;find_action(&js)})).collect::<Vec<_>>();
   handles.into_iter().filter_map(|h|h.join().ok().flatten()).next()
  });if let Some(action)=result{if let Ok(mut cache)=ACTION_CACHE.get_or_init(||Mutex::new(None)).lock(){*cache=Some((deploy.into(),action.clone()));}return Ok(action)}
 }Err("Could not discover current Time.ir city action from public scripts".into())
}
fn fetch_route(route:&network::Route,day:chrono::NaiveDate,seconds:u64,auto_discover:bool,city:&City)->Result<Value,String>{
 let client=network::client(route,seconds)?;
 let html=body(client.get(SITE).header("Accept-Encoding","identity").header("Accept","text/html,*/*;q=0.8").header("Accept-Language","fa-IR,fa;q=0.9").header("Cache-Control","no-cache").send().map_err(|e|format!("Home request failed: {e}"))?)?;
 let mut v=parse_home_for(&html,day,city)?;
 if v["prayers"].is_null(){let deployment=deployment_id(&html);let action=known_action(deployment);let jalali=crate::calendar::to_jalali(day);
   match city_request(&client,jalali,deployment,&action,city){Ok(p)=>v["prayers"]=p,Err(first)=>{
    let retried=if auto_discover&&(first.contains("HTTP")||first.contains("action result missing")||first.contains("Time.ir action:")||first.contains("Time.ir validation:")){discover(&client,&html,deployment).and_then(|a|if a!=action{city_request(&client,jalali,deployment,&a,city)}else{Err("Current action ID matches attempted ID".into())})}else{Err("Action discovery not attempted (disabled or transport error)".into())};
    match retried{Ok(p)=>v["prayers"]=p,Err(second)=>{v["prayer_error"]=json!(true);v["prayer_error_detail"]=json!(format!("{first}; {second}"));}}
   }}
 }
 v["route"]=json!(route.label);Ok(v)
}
fn browser_route(route:&network::Route,day:chrono::NaiveDate,city:&City)->Result<Value,String>{
 let python=crate::data_path().with_file_name("timeir-browser").join("bin/python");
 if !python.is_file(){return Err("Browser fallback not installed; run scripts/setup-timeir-browser.sh".into())}
 let mut cmd=crate::host_command::command("timeout");
 cmd.args(["--kill-after=2s","30s"]).arg(python).arg("-c").arg(include_str!("../../scripts/timeir-browser.py")).args(["--province",&city.province,"--city",&city.title]);
 if let Some(proxy)=&route.proxy{if !network::valid_proxy(proxy){return Err("Invalid browser proxy".into())}cmd.arg("--proxy").arg(proxy);}
 let output=cmd.output().map_err(|e|format!("Browser fallback could not start: {e}"))?;
 if !output.status.success(){return Err(format!("Browser fallback failed: {}",String::from_utf8_lossy(&output.stderr).chars().take(500).collect::<String>()))}
 if output.stdout.len()>16_000_000{return Err("Browser response too large".into())}
 let packet:Value=serde_json::from_slice(&output.stdout).map_err(|e|format!("Invalid browser response: {e}"))?;
 let mut v=parse_home_for(packet["home"].as_str().ok_or("Browser page missing")?,day,city)?;
 if v["prayers"].is_null(){if let Some(list)=packet["responses"].as_array(){for raw in list.iter().filter_map(Value::as_str){if let Ok(p)=parse_city(raw,crate::calendar::to_jalali(day),city){v["prayers"]=p;break}}}}
 if v["prayers"].is_null(){return Err(format!("Browser did not return a verified selected-city timetable: {}",packet["detail"].as_str().unwrap_or("no city response")))}
 v["route"]=json!(format!("browser-{}",route.label));Ok(v)
}
fn cache_path(city:&City,day:chrono::NaiveDate)->std::path::PathBuf{crate::data_path().with_file_name(format!("iran-briefing-timeir-{}-{}.json",city.id,day.format("%Y-%m-%d")))}
fn cache_write(v:&Value,city:&City,day:chrono::NaiveDate){let path=cache_path(city,day);if let Some(parent)=path.parent(){let _=std::fs::create_dir_all(parent);}let tmp=path.with_extension("tmp");if std::fs::write(&tmp,v.to_string()).is_ok(){let _=std::fs::rename(tmp,&path);}}
pub(crate) fn import_html(db:&rusqlite::Connection,html:&str)->Result<Value,String>{
 if html.len() as u64>MAX_BODY{return Err("Saved Time.ir page is too large".into())}
 let _guard=LOCK.get_or_init(||Mutex::new(())).lock().map_err(|_|"Briefing lock unavailable")?;
 let city=selected_city(db)?;let day=iran_day();let mut v=parse_home_for(html,day,&city)?;
 if v["prayers"].is_null(){return Err("Saved page does not contain today's selected-city timetable. Select the same city before saving; other cities and old dates are rejected.".into())}
 if iran_day()!=day{return Err("Iran date changed; import again".into())}v["route"]=json!("saved-page");v["cached"]=json!(true);v["imported"]=json!(true);cache_write(&v,&city,day);Ok(v)
}
pub(crate) fn load(db:&rusqlite::Connection,force:bool)->Result<Value,String>{
 let _guard=LOCK.get_or_init(||Mutex::new(())).lock().map_err(|_|"Briefing lock unavailable")?;
 let city=selected_city(db)?;let day=iran_day();let date=day.format("%Y-%m-%d").to_string();
 let path=cache_path(&city,day);
 let cache=std::fs::read(&path).or_else(|_|std::fs::read(crate::data_path().with_file_name(format!("iran-briefing-{}-{}.json",city.id,date)))).ok().and_then(|b|serde_json::from_slice::<Value>(&b).ok()).filter(|v|v["date"].as_str()==Some(date.as_str())&&v["city_id"].as_i64()==Some(city.id)&&v["province_id"].as_i64()==Some(city.province_id)&&v["source"].as_str()==Some(SITE));
 let cache=cache.map(|mut v|{normalize_times(&mut v["prayers"]);if !valid_prayers_for(&v["prayers"],crate::calendar::to_jalali(day),&city){v["prayers"]=Value::Null;}v});
 if !force {if let Some(mut v)=cache.clone(){let age=Utc::now().timestamp()-v["fetched_at"].as_i64().unwrap_or(0);if (0..(if v["prayers"].is_null(){network::setting(db,"iran_retry_seconds","180").parse::<i64>().unwrap_or(180).clamp(60,1800)}else{21600})).contains(&age){if iran_day()!=day{return Err("Iran date changed; refresh briefing".into())}v["cached"]=json!(true);return Ok(v)}}}
 let mode=network::setting(db,"iran_network_mode","auto");let proxy=network::setting(db,"network_proxy_url",network::DEFAULT_PROXY);
 let seconds=network::setting(db,"iran_timeout","7").parse::<u64>().unwrap_or(7).clamp(3,20);
 let auto_discover=network::setting(db,"iran_discovery","true")!="false";
 let mut attempts=Vec::new();let mut best:Option<Value>=None;
 let browser_enabled=network::setting(db,"iran_browser_fallback","true")!="false";
 let browser_first=browser_enabled&&network::setting(db,"iran_browser_first","false")=="true";
 if browser_first{for route in network::routes(&mode,&proxy){let at=Instant::now();match browser_route(&route,day,&city){Ok(v)=>{attempts.push(json!({"route":format!("browser-{}",route.label),"ok":true,"ms":at.elapsed().as_millis() as u64}));best=Some(v);break},Err(e)=>attempts.push(json!({"route":format!("browser-{}",route.label),"ok":false,"ms":at.elapsed().as_millis() as u64,"detail":e}))}}}
 for route in network::routes(&mode,&proxy){if best.as_ref().map(|v|!v["prayers"].is_null()).unwrap_or(false){break}let at=Instant::now();match fetch_route(&route,day,seconds,auto_discover,&city){
  Ok(v)=>{let complete=!v["prayers"].is_null();attempts.push(json!({"route":route.label,"ok":complete,"ms":at.elapsed().as_millis() as u64,"detail":v["prayer_error_detail"]}));if complete{best=Some(v);break}if best.is_none(){best=Some(v);}},
  Err(e)=>attempts.push(json!({"route":route.label,"ok":false,"ms":at.elapsed().as_millis() as u64,"detail":e}))
 }}
 if best.as_ref().map(|v|v["prayers"].is_null()).unwrap_or(true) && browser_enabled && !browser_first {
  for route in network::routes(&mode,&proxy){let at=Instant::now();match browser_route(&route,day,&city){Ok(v)=>{attempts.push(json!({"route":format!("browser-{}",route.label),"ok":true,"ms":at.elapsed().as_millis() as u64}));best=Some(v);break},Err(e)=>attempts.push(json!({"route":format!("browser-{}",route.label),"ok":false,"ms":at.elapsed().as_millis() as u64,"detail":e}))}}
 }
 let mut v=if let Some(v)=best{v}else if let Some(mut v)=cache.clone(){v["cached"]=json!(true);v["offline"]=json!(true);v}else{return Err(attempts.iter().map(|a|format!("{}: {}",a["route"].as_str().unwrap_or("network"),a["detail"].as_str().unwrap_or("failed"))).collect::<Vec<_>>().join("; "))};
 if v["prayers"].is_null(){if let Some(previous)=cache.as_ref(){if valid_prayers_for(&previous["prayers"],crate::calendar::to_jalali(day),&city){v["prayers"]=previous["prayers"].clone();v["cached_prayers"]=json!(true);}}}
 v["attempts"]=json!(attempts);if iran_day()!=day{return Err("Iran date changed; refresh briefing".into())}
 if !v["offline"].as_bool().unwrap_or(false){cache_write(&v,&city,day);}
 Ok(v)
}
#[cfg(test)]fn parse_home(html:&str,day:chrono::NaiveDate)->Result<Value,String>{parse_home_for(html,day,&qom_city())}
#[cfg(test)]fn parse_qom(raw:&str,day:(i32,u32,u32))->Result<Value,String>{parse_city(raw,day,&qom_city())}
#[cfg(test)]mod tests{use super::*;#[test]fn verified_fixture(){let html=include_str!("../../tests/fixtures/timeir-qom.html");let d=chrono::NaiveDate::from_ymd_opt(2026,12,2).unwrap();let v=parse_home(html,d).unwrap();assert_eq!(v["prayers"]["azan_morning"],"05:27");assert_eq!(v["hijri"],"1448-06-22");assert_eq!(v["events"],json!([]));assert_eq!(v["upcoming"][0]["date"],"2026-12-10");assert!(parse_home(html,d.succ_opt().unwrap()).is_err());let wrong=html.replace("234","1");assert!(parse_home(&wrong,d).unwrap()["prayers"].is_null());}}

#[cfg(test)]mod repair_tests{use super::*;#[test]fn discovered_named_action(){let js=r#"(0,x.createServerReference)("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",a,b,c,"fetchEphemerisByCityAction")"#;assert_eq!(find_action(js).as_deref(),Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));assert!(find_action(&js.replace("fetchEphemerisByCityAction","otherAction")).is_none());}#[test]fn referenced_qom_and_time_normalization(){let fixture=include_str!("../../tests/fixtures/timeir-qom.html");let day=chrono::NaiveDate::from_ymd_opt(2026,12,2).unwrap();let mut p=parse_home(fixture,day).unwrap()["prayers"].clone();p["sunrise"]=json!("6:56");let raw=format!("0:T3,abc1:{{\"status_code\":200,\"data\":\"$2\"}}\n2:{}\n",p);assert_eq!(parse_qom(&raw,(1405,9,11)).unwrap()["sunrise"],"06:56");assert!(parse_qom(&raw,(1405,9,12)).is_err());p["city_id"]=json!(1);assert!(parse_qom(&format!("1:{}",json!({"status_code":200,"data":p})),(1405,9,11)).is_err());}}

#[cfg(test)]mod v057_tests{use super::*;#[test]fn checks_every_success_envelope(){let html=include_str!("../../tests/fixtures/timeir-qom.html");let day=chrono::NaiveDate::from_ymd_opt(2026,12,2).unwrap();let p=parse_home(html,day).unwrap()["prayers"].clone();let mut wrong=p.clone();wrong["city_id"]=json!(95);let raw=format!("0:{{\"a\":\"$1\"}}\n1:{}\n2:{}\n",json!({"status_code":200,"data":wrong}),json!({"status_code":200,"data":p}));let result=parse_qom(&raw,(1405,9,11)).unwrap();assert_eq!(result["sunset"],"16:56");assert_eq!(result["azan_night"],"17:14");assert!(parse_qom(&raw,(1405,9,12)).is_err());}}
