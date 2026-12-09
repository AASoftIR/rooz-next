//! Explicit network routes. Never silently inherit environment proxies.
use rusqlite::Connection;
use reqwest::blocking::Client;
use std::time::Duration;
pub(crate) fn setting(db:&Connection,key:&str,default:&str)->String {
 db.query_row("SELECT value FROM settings WHERE key=?1",[key],|r|r.get::<_,String>(0)).unwrap_or_else(|_|default.into())
}
pub(crate) const DEFAULT_PROXY:&str="socks5h://127.0.0.1:10808";
pub(crate) fn valid_proxy(value:&str)->bool {
 if value.len()>200||value.contains('@')||value.chars().any(char::is_whitespace){return false}
 reqwest::Url::parse(value).ok().map(|u|matches!(u.scheme(),"socks5h"|"socks5"|"http"|"https")&&u.host_str().is_some()&&u.port().is_some()&&u.username().is_empty()&&u.password().is_none()&&u.query().is_none()&&u.fragment().is_none()&&matches!(u.path(),""|"/")).unwrap_or(false)
}
#[derive(Clone,Debug,PartialEq,Eq)]
pub(crate) struct Route {pub label:&'static str,pub proxy:Option<String>}
pub(crate) fn routes(mode:&str,proxy:&str)->Vec<Route>{
 let direct=Route{label:"direct",proxy:None};let via=Route{label:"proxy",proxy:Some(proxy.into())};
 match mode{"direct"=>vec![direct],"proxy"=>vec![via],_=>vec![direct,via]}
}
pub(crate) fn client(route:&Route,seconds:u64)->Result<Client,String>{
 let mut b=Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(seconds.min(5))).timeout(Duration::from_secs(seconds)).user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
 if let Some(p)=&route.proxy{if !valid_proxy(p){return Err("Invalid proxy URL (scheme, host and port required)".into())}b=b.proxy(reqwest::Proxy::all(p).map_err(|_|"Invalid proxy configuration")?);}
 b.build().map_err(|_|"Could not initialize HTTPS client".into())
}
#[cfg(test)]mod tests{use super::*;#[test]fn route_policy(){assert_eq!(routes("auto",DEFAULT_PROXY).iter().map(|r|r.label).collect::<Vec<_>>(),["direct","proxy"]);assert_eq!(routes("direct",DEFAULT_PROXY).len(),1);assert!(routes("proxy",DEFAULT_PROXY)[0].proxy.is_some());assert!(valid_proxy(DEFAULT_PROXY));assert!(valid_proxy("http://127.0.0.1:10808"));assert!(!valid_proxy("http://user:password@127.0.0.1:10808"));}}
