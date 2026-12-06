/** Real browser-content-script VM regressions; no Chromium service required. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function scan(browserName, pageUrl, links = []) {
  const script = source(`extensions/${browserName}/content.js`);
  let handler;
  const poster = 'https://cdn.example.test/poster.webp';
  const nodes = links.map(href => ({
    nodeType:1, tagName:'A', textContent:'Social post',
    getAttribute: key => key === 'href' ? href : null,
    hasAttribute: () => false,
    matches: selector => selector.includes('a[href]'),
    querySelectorAll: () => []
  }));
  const root = {nodeType:1,matches:()=>false,querySelectorAll:()=>[],contains:()=>false};
  const document = {
    title:'A real post',baseURI:pageUrl,documentElement:root,
    querySelector: selector => selector.includes('og:image') ? {content:poster} : null,
    querySelectorAll: selector => selector.startsWith('a[href]') ? nodes : [],
    addEventListener(){}
  };
  const browser = {runtime:{onMessage:{addListener:fn=>{handler=fn}},sendMessage:async()=>({ok:true})},
    storage:{local:{get:async()=>({inlineButtons:false})},onChanged:{addListener(){}}}};
  const window = {addEventListener(){}};window.top=window;
  const location = {href:pageUrl};
  runInNewContext(script, {window,document,browser,location,navigator:{userAgent:'test'},URL,Set,Map,WeakSet,Number,
    MutationObserver:class{observe(){}},PerformanceObserver:class{observe(){}},performance:{getEntriesByType:()=>[]},
    setTimeout:()=>0,clearTimeout(){},setInterval(){},console}, {filename:browserName+'/content.js'});
  let result;handler({type:'omnigetScan'},null,value=>result=value);
  return result.resources;
}

for (const browser of ['chromium','firefox']) {
  for (const [url,sourceName] of [
    ['https://www.instagram.com/reel/DA_12xZ/','social-post'],
    ['https://x.com/author/status/1234567890','social-post'],
    ['https://mobile.twitter.com/author/status/987654','social-post']
  ]) {
    const rows=scan(browser,url);
    const found=rows.find(r=>r.source===sourceName&&r.url===url);
    assert.ok(found,`${browser} missed ${url}`);
    assert.equal(found.kind,'video');
    assert.equal(found.thumbnail,'https://cdn.example.test/poster.webp');
  }
  assert.equal(scan(browser,'https://www.instagram.com.attacker.test/reel/fake').length,0,'host spoof should not be classified');
  const links=scan(browser,'https://example.test/feed',[
    'https://instagram.com/p/ABCD/','https://x.com/person/status/456',
    'https://x.com.attacker.test/person/status/456','https://example.test/next'
  ]);
  assert.equal(links.length,2,`${browser} social feed link discovery should avoid unrelated navigation`);
  assert.ok(links.every(r=>r.kind==='video'));
  const popup=source(`extensions/${browser}/popup.js`);
  const content=source(`extensions/${browser}/content.js`);
  assert.match(content,/Boolean\(socialPost\(href\)\)/,'social links should activate the inline download icon');
  assert.match(content,/targetKind = video \|\| socialPost\(direct\) \? 'video'/,'inline captures should send posts to the media engine');
  assert.match(content,/Download social post/,'social hover control needs a clear action label');
  assert.match(popup,/requiresMediaExtractor\(r\)/,'social pages must not be offered as native HTML downloads');
  assert.doesNotMatch(popup,/\.innerHTML\s*=/,'untrusted popup data must remain DOM-only');
  console.log(`${browser} social discovery PASS: posts, authenticated page hints, feed links and spoof rejection`);
}

const main=source('src/main.ts'),commands=source('src-tauri/src/commands.rs');
const rustSocial=source('src-tauri/src/social.rs'),core=source('src-tauri/src/proxy_core.rs');
const worker=source('src-tauri/python/telegram_worker.py');
assert.match(main,/function renderInsights|async function renderInsights/);
assert.match(main,/async function renderSocial/);
assert.match(main,/async function renderNetwork/);
assert.match(main,/scheduleAddedJobsRefresh/);
assert.match(commands,/social::platform\(url\)/);
assert.match(commands,/pub fn enqueue_social/);
assert.match(rustSocial,/accepts_only_actual_social_posts/);
assert.match(core,/impl Drop for RunningCore/);
assert.match(core,/"listen":"127\.0\.0\.1"/);
assert.match(core,/mode\(0o600\)/);
assert.match(worker,/method_login_bot/);
assert.match(worker,/await client\.sign_in\(bot_token=token\)/);
console.log('Desktop integration PASS: social routing, local analytics, coalesced updates, Xray lifecycle, bot sessions');
