// In-memory imports only. Unknown share parameters fail closed rather than silently
// dropping security or transport settings. Full Xray JSON remains the escape hatch.
export type ProxyProfile = {label:string; protocol:string; config:string};
const MAX=256*1024;
const obj=(v:unknown):v is Record<string,any> => !!v&&typeof v==='object'&&!Array.isArray(v);
function b64(s:string):string { const v=s.replace(/-/g,'+').replace(/_/g,'/').replace(/\s/g,''); return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(v+'='.repeat((4-v.length%4)%4)),c=>c.charCodeAt(0))); }
function port(v:unknown):number {const p=Number(v);if(!Number.isInteger(p)||p<1||p>65535)throw Error('Invalid server port');return p;}
function address(v:unknown):string {const s=String(v||'').replace(/^\[|\]$/g,'');if(!s||/[\s/@?#]/.test(s))throw Error('Invalid server address');return s;}
function wrap(label:string,protocol:string,settings:object,streamSettings?:object):ProxyProfile {return {label:label.slice(0,100),protocol,config:JSON.stringify({outbounds:[{tag:'proxy',protocol,settings,...(streamSettings?{streamSettings}:{})}]},null,2)};}
function stream(q:Record<string,string>):object {
 const network=({tcp:'raw',splithttp:'xhttp',websocket:'ws'} as Record<string,string>)[q.type||'tcp']||q.type||'raw';
 const security=q.security||'none';
 if(security!=='tls'&&['ech','pcs','vcn','alpn'].some(k=>q[k]))throw Error('TLS-only share option');
 if(security!=='reality'&&['pbk','sid','spx','pqv'].some(k=>q[k]))throw Error('REALITY-only share option');
 if(network!=='xhttp'&&q.extra)throw Error('XHTTP-only extra');
 if(network==='grpc'&&q.mode&&!['gun','multi'].includes(q.mode))throw Error('Unsupported gRPC mode; use full JSON');if(!['none','tls','reality'].includes(security))throw Error('Unsupported transport security; use full JSON');
 const s:Record<string,any>={network,method:network==='ws'?'websocket':network,security};
 if(security==='tls')s.tlsSettings={...(q.ech?{echConfigList:q.ech}:{}),...(q.pcs?{pinnedPeerCertSha256:q.pcs}:{}),...(q.vcn?{verifyPeerCertByName:q.vcn}:{}),...(q.sni?{serverName:q.sni}:{}),...(q.fp?{fingerprint:q.fp}:{}),...(q.alpn?{alpn:q.alpn.split(',')}:{} )};
 if(security==='reality'){if(!q.pbk||!q.sni)throw Error('REALITY requires a public key and server name');s.realitySettings={serverName:q.sni,fingerprint:q.fp||'chrome',password:q.pbk,shortId:q.sid||'',spiderX:q.spx||'',...(q.pqv?{mldsa65Verify:q.pqv}:{})};}
 if(q.allowInsecure&&q.allowInsecure!=='0'&&q.allowInsecure!=='false')throw Error('Insecure TLS is not imported from share links');
 switch(network){
 case 'raw': if(q.headerType&&q.headerType!=='none')throw Error('Custom RAW header requires full JSON');break;
 case 'ws': s.wsSettings={path:q.path||'/',...(q.host?{host:q.host}:{})};break;
 case 'grpc': s.grpcSettings={serviceName:q.serviceName||'',multiMode:q.mode==='multi',...(q.authority?{authority:q.authority}:{})};break;
 case 'httpupgrade':s.httpupgradeSettings={path:q.path||'/',...(q.host?{host:q.host}:{})};break;
 case 'xhttp':s.xhttpSettings={path:q.path||'/',...(q.host?{host:q.host}:{}),mode:q.mode||'auto',...(q.extra?{extra:JSON.parse(q.extra)}:{})};if(q.extra&&!obj(s.xhttpSettings.extra))throw Error('Invalid XHTTP extra');break;
 default:throw Error('Unsupported share-link transport; use full JSON');
 }
 if(q.fm){const fm=JSON.parse(q.fm);if(!obj(fm))throw Error('Invalid FinalMask');s.finalmask=fm;}
 return s;
}
function query(u:URL):Record<string,string>{const allowed=new Set(['type','security','sni','fp','alpn','pbk','sid','spx','pqv','flow','encryption','path','host','serviceName','mode','authority','extra','fm','headerType','allowInsecure','ech','pcs','vcn']);const out:Record<string,string>=Object.create(null);for(const [k,v] of u.searchParams){if(!allowed.has(k)||k in out)throw Error('Unsupported or duplicate share parameter; use full JSON');out[k]=v;}return out;}
function parseLink(raw:string):ProxyProfile {
 if(raw.startsWith('vmess://')&&!raw.slice(8).includes('@')){
  const v:unknown=JSON.parse(b64(raw.slice(8)));if(!obj(v))throw Error('Invalid VMess profile');
  const supported=new Set(['v','ps','add','port','id','aid','scy','net','type','host','path','tls','sni','alpn','fp','allowInsecure']);if(Object.keys(v).some(k=>!supported.has(k)))throw Error('Unknown VMess fields; use full JSON');
  if(!v.id||Number(v.aid||0)!==0)throw Error('Only VMess AEAD (alterId 0) is supported');
  const q={type:String(v.net||'tcp'),security:String(v.tls||'none'),host:String(v.host||''),path:String(v.path||''),sni:String(v.sni||''),alpn:String(v.alpn||''),fp:String(v.fp||''),headerType:String(v.type||'none'),allowInsecure:String(v.allowInsecure||'0'),serviceName:String(v.path||'')};
  return wrap(String(v.ps||'VMess'),'vmess',{vnext:[{address:address(v.add),port:port(v.port),users:[{id:String(v.id),alterId:0,security:String(v.scy||'auto')}]}]},stream(q));
 }
 // SIP002 Shadowsocks or legacy base64 of method:password@host:port.
 if(raw.startsWith('ss://')){let body=raw.slice(5);const hash=body.indexOf('#');const label=hash<0?'Shadowsocks':decodeURIComponent(body.slice(hash+1));if(hash>=0)body=body.slice(0,hash);if(body.includes('?'))throw Error('Shadowsocks plugins require full JSON');if(!body.includes('@'))body=b64(body);const at=body.lastIndexOf('@');if(at<1)throw Error('Invalid Shadowsocks profile');let auth=body.slice(0,at);if(!auth.includes(':'))auth=b64(auth);const split=auth.indexOf(':');if(split<1)throw Error('Invalid Shadowsocks credentials');const u=new URL('ss://'+body.slice(at+1));if((u.pathname!==''&&u.pathname!=='/')||u.search||u.hash)throw Error('Invalid Shadowsocks endpoint');return wrap(label,'shadowsocks',{servers:[{address:address(u.hostname),port:port(u.port),method:decodeURIComponent(auth.slice(0,split)),password:decodeURIComponent(auth.slice(split+1))}]});}
 if(raw.startsWith('hysteria2://')||raw.startsWith('hy2://')){
  const h=new URL(raw),q=Object.fromEntries(h.searchParams);if([...h.searchParams].length!==Object.keys(q).length||Object.keys(q).some(k=>!['sni','insecure'].includes(k))||q.insecure&&q.insecure!=='0'||h.pathname!==''&&h.pathname!=='/')throw Error('Advanced Hysteria settings require full JSON');
  const host=address(h.hostname),auth=decodeURIComponent(h.username)+(h.password?':'+decodeURIComponent(h.password):'');if(!auth)throw Error('Missing Hysteria authentication');
  return wrap(decodeURIComponent(h.hash.slice(1))||'Hysteria2','hysteria',{address:host,port:port(h.port||443)},{network:'hysteria',method:'hysteria',security:'tls',tlsSettings:{serverName:q.sni||host},hysteriaSettings:{version:2,auth}});
 }
 const u=new URL(raw);const protocol=u.protocol.slice(0,-1);if(!['vless','vmess','trojan','socks','socks5','socks5h','http','https'].includes(protocol))throw Error('Unsupported share scheme; use full Xray JSON');
 if(u.pathname!==''&&u.pathname!=='/')throw Error('Unsupported share path; use full JSON');
 const q=query(u), host=address(u.hostname), p=port(u.port|| (protocol==='http'?80:protocol==='https'?443:0)), user=decodeURIComponent(u.username), pass=decodeURIComponent(u.password), label=decodeURIComponent(u.hash.slice(1))||`${protocol.toUpperCase()} · ${host}`;
 if(['http','https','socks','socks5','socks5h'].includes(protocol)){if(Object.keys(q).length)throw Error('Proxy query options require full JSON');return wrap(label,protocol.startsWith('socks')?'socks':'http',{servers:[{address:host,port:p,...(user?{users:[{user,pass}]}:{})}]},protocol==='https'?{network:'raw',security:'tls',tlsSettings:{serverName:host}}:undefined);}
 if(!user||pass)throw Error('Invalid proxy credentials');
 if(protocol!=='vless'&&q.flow)throw Error('VLESS-only flow');
 if(protocol==='trojan'&&q.encryption)throw Error('Unsupported Trojan encryption option');
 if(protocol==='trojan')return wrap(label,protocol,{servers:[{address:host,port:p,password:user}]},stream({...q,sni:q.sni||host,security:q.security||'tls'}));
 return wrap(label,protocol,{vnext:[{address:host,port:p,users:[{id:user,...(protocol==='vless'?{encryption:q.encryption||'none',...(q.flow?{flow:q.flow}:{})}:{alterId:0,security:q.encryption||'auto'})}]}]},stream({...q,sni:q.sni||host}));
}
export function importProxyProfiles(input:string):{profiles:ProxyProfile[];errors:string[]} {
 let raw=input.trim();if(!raw||raw.length>MAX)throw Error('Paste a profile or subscription (maximum 256 KiB)');
 if(raw.startsWith('{')){const v:unknown=JSON.parse(raw);if(!obj(v)||!Array.isArray(v.outbounds)||!v.outbounds.length)throw Error('Expected full Xray JSON with outbounds');return {profiles:[{label:'Full Xray JSON',protocol:'JSON',config:raw}],errors:[]};}
 if(!raw.includes('://'))raw=b64(raw);if(raw.length>MAX)throw Error('Decoded subscription exceeds limit');
 const lines=raw.split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#'));if(lines.length>100)throw Error('Maximum 100 profiles per import');
 const profiles:ProxyProfile[]=[],errors:string[]=[];for(const [i,line] of lines.entries()){try{profiles.push(parseLink(line));}catch{errors.push(`Profile ${i+1}: unsupported or malformed settings. Use full Xray JSON.`);}}
 if(!profiles.length)throw Error('No compatible profiles. Paste full Xray JSON for advanced protocols or options.');return {profiles,errors};
}
