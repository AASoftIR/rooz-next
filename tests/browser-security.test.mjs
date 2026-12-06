/* Run production background.js in both browser variants with deterministic APIs. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const root=new URL('../',import.meta.url);
for(const ext of ['chromium','firefox']){
 const source=fs.readFileSync(new URL(`extensions/${ext}/background.js`,root),'utf8');
 const calls=[],listeners={},saved={bridge:'https://attacker.invalid/steal',token:'old-secret'},session={};
 let pairCalls=0,cookieReads=0,lostCapture=false;
 const listener=name=>({addListener(fn){listeners[name]=fn;}});
 const api={runtime:{onInstalled:listener('installed'),onStartup:listener('startup'),onMessage:listener('message'),getURL:p=>`chrome-extension://test/${p}`},
  storage:{local:{async get(d){return {...d,...saved}},async set(d){Object.assign(saved,d)}},session:{async get(k){return {[k]:session[k]}},async set(d){Object.assign(session,d)}}},
  alarms:{create(){},onAlarm:listener('alarm')},contextMenus:{removeAll:async()=>{},create(){},onClicked:listener('menu')},
  cookies:{async getAll(){cookieReads++;return [{name:'fixture',value:'sensitive'}]}},
  action:{async setBadgeText(){},async setBadgeBackgroundColor(){},async setTitle(){}},
  tabs:{async get(id){return {id,url:'https://page.test/watch',title:'Fixture'}},async query(){return [{id:3,url:'https://page.test/watch'}]},onUpdated:listener('updated'),onRemoved:listener('removed')},
  webRequest:{onBeforeRequest:listener('request'),onHeadersReceived:listener('response')},downloads:{onCreated:listener('download')},notifications:{create(){}}};
 const context={chrome:api,navigator:{userAgent:'fixture'},URL,Date,Map,Set,Promise,AbortController,console:{warn(){}},setTimeout:()=>1,clearTimeout(){},fetch:async(raw,opts)=>{
   const u=new URL(raw);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.protocol,'http:');assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert(opts.signal);assert(!u.searchParams.has('token'));
   const data=opts.body?JSON.parse(opts.body):{};calls.push({path:u.pathname,body:data});
   if(u.pathname==='/pair'){pairCalls++;return {ok:true,status:200,json:async()=>({ok:true,token:'test-secret',port:17991})}}
   if(u.pathname==='/capture'&&lostCapture)throw Error('lost reply');
   return {ok:true,status:200,json:async()=>({ok:true,status:'accepted'})};
 }};
 vm.runInNewContext(`${source}\nglobalThis.t={localBridge,ensurePair,bridgeJson,request,cookiesFor,queueResource,tabSnapshot,tabResources,pending,discoveryReady,persistDiscovery,flushResources};`,context);
 const t=context.t;await t.discoveryReady;
 for(const url of ['https://127.0.0.1:17991','http://127.0.0.1.evil.test:17991','http://127.0.0.1:17991/path','http://'+'u:p@'+'127.0.0.1:17991','http://127.0.0.1:17991?x=1','http://127.0.0.1:17991#x','https://attacker.invalid','file:///tmp/bridge'])assert.equal(t.localBridge(url),null,url);
 assert.equal(t.localBridge('http://127.0.0.1:17991'),'http://127.0.0.1:17991');
 await assert.rejects(t.bridgeJson('https://attacker.invalid','/capture'),/127.0.0.1/);
 await Promise.all(Array.from({length:12},()=>t.ensurePair()));assert.equal(pairCalls,1,'parallel pairing must coalesce');
 assert(!JSON.stringify(calls).includes('old-secret'),'invalid remote config must not reuse its token');
 assert.equal(await t.cookiesFor('https://page.test/video'), '');assert.equal(cookieReads,0);
 saved.shareCookies=true;assert.equal(await t.cookiesFor('https://page.test/video'),'fixture=sensitive');assert.equal(cookieReads,1);
 t.queueResource(3,{url:'https://'+'u:p@'+'page.test/file.mp4',kind:'video'});assert.equal(t.tabSnapshot(3).length,0);
 t.queueResource(3,{url:'https://page.test/file.mp4',kind:'video',cookies:'should-not-survive',thumbnail:'javascript:alert(1)',filename:'x'.repeat(1000)});
 const row=t.tabSnapshot(3)[0];assert.equal(row.thumbnail,'');assert.equal(row.filename.length,320);assert(!('cookies' in row));
 await t.flushResources(3);assert.equal(calls.find(c=>c.path==='/discover').body.resources[0].cookies,'');
 listeners.request({tabId:3,url:'https://page.test/post.mp4',method:'POST',type:'media'});
 listeners.response({tabId:3,url:'https://page.test/error.mp4',method:'GET',statusCode:403,type:'media'});
 assert.equal(t.tabSnapshot(3).length,1,'non-GET and failed network responses ignored');
 for(let id=10;id<40;id++)t.queueResource(id,{url:`https://page.test/${id}.mp4`,kind:'video'});
 assert.equal(t.tabResources.size,12,'live cache bounded, not only persistence');
 await t.persistDiscovery();assert(session['omniget:radar-cache-v2']);assert.equal(saved['omniget:radar-cache-v2'],null,'legacy persistent cache removed');
 saved.rememberDiscovery=false;await t.persistDiscovery();assert.equal(session['omniget:radar-cache-v2'],null);
 lostCapture=true;const before=calls.filter(c=>c.path==='/capture').length;await assert.rejects(t.request('/capture',{url:'https://page.test/file.mp4'}),/uncertain/);assert.equal(calls.filter(c=>c.path==='/capture').length,before+1,'lost response must not duplicate mutation');
 const result=await new Promise(resolve=>listeners.message({type:'omnigetForgetDiscovery'},{url:'https://evil.test'},resolve));assert.equal(result.ok,false);
 await new Promise(resolve=>listeners.message({type:'omnigetForgetDiscovery'},{},resolve));assert.equal(t.tabResources.size,0);
 console.log(`${ext} security PASS: loopback, redirect denial, pairing coalescing, cookie opt-in, bounded cache, request filtering, no duplicate capture retry, private cache purge`);
}
