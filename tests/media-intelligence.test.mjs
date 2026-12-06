/** Dependency-free browser discovery regression test (does not require Chromium). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const popup = read('extensions/chromium/popup.js');
const html = read('extensions/chromium/popup.html');
const main = read('src/main.ts');

for (const id of ['hostFilter','previewOnly','liveState','selectMedia','copyPlaylist']) {
  assert.ok(html.includes(`id="${id}"`), `missing ${id} UX control`);
}
assert.match(popup, /#EXTM3U/, 'playlist export must use real M3U syntax');
assert.match(popup, /refreshHosts\(\)/, 'website filters must update when resources change');
assert.doesNotMatch(popup, /\.innerHTML\s*=/, 'browser popup must not interpolate untrusted HTML');
assert.match(main, /new Map\(items\.map\(item=>\[item\.id,item\]\)\)/, 'library actions must resolve library IDs');
assert.match(main, /id="recover-failed"/, 'dashboard must expose failed job recovery');
assert.match(main, /id="cmd-query"/, 'command center must have a searchable input');

const createResource = (url, tag = 'a') => ({
  nodeType: 1,
  tagName: tag.toUpperCase(),
  getAttribute(name) { return name === 'href' ? url : null; },
  matches(selector) { return tag === 'a' && selector.includes('a[href]'); },
  querySelectorAll() { return []; },
  hasAttribute() { return false; }
});

for (const extension of ['chromium','firefox']) {
  const script = read(`extensions/${extension}/content.js`);
  const scheduled = new Map();
  let timerId = 0, listener;
  const sent = [];
  const data = {
    '@type': 'VideoObject', name: 'Hidden video endpoint',
    contentUrl: 'https://media.test/watch?id=42',
    thumbnailUrl: 'https://media.test/poster.jpg', duration: 'PT1M23S'
  };
  const schema = {
    nodeType: 1, textContent: JSON.stringify(data),
    matches: selector => selector.includes('script[type="application/ld+json"]')
  };
  const og = {
    nodeType: 1, content: 'https://media.test/ogvideo?id=1',
    getAttribute: name => name === 'property' ? 'og:video' : null,
    matches: selector => selector.includes('meta[property="og:video"]')
  };
  let firstPaintReads = 0;
  const anchors = Array.from({ length: 2350 }, (_,i) => {
    const row = createResource(`https://media.test/listing?id=${i}`);
    const get = row.getAttribute;
    row.getAttribute = name => {if(name === 'href')firstPaintReads++;return get(name);};
    return row;
  });
  anchors.unshift({
    nodeType:1, matches: selector => selector.includes('[data-hls]'),
    getAttribute: name => name === 'data-hls' ? 'https://media.test/stream?token=redacted' : null,
    querySelectorAll() {return [];}
  });
  anchors.push(createResource('https://media.test/archive.zip'));
  const root = { nodeType: 1, matches: () => false, contains: () => false };
  const document = {
    baseURI: 'https://media.test/page', title: 'Media test', documentElement: root,
    querySelector: () => null,
    querySelectorAll(selector) { return selector.startsWith('video,audio') ? [schema, og] : anchors; },
    addEventListener() {}
  };
  const browser = {
    runtime: { onMessage: { addListener: cb => { listener = cb; } }, sendMessage: async msg => { sent.push(msg); return {ok:true}; } },
    storage: { local: {get: async () => ({ inlineButtons:false })}, onChanged: {addListener(){}} }
  };
  const window = {addEventListener() {}};window.top = window;
  const context = {
    window, document, browser, navigator: {userAgent:'OmniGet fixture'},
    location: {href:'https://media.test/page'}, URL, Set, WeakSet, Map, Number,
    MutationObserver: class {observe(){}}, PerformanceObserver: class {observe(){}},
    performance: { getEntriesByType: () => [] },
    setTimeout: (fn, delay) => { const id=++timerId;scheduled.set(id,{fn,delay});return id; },
    clearTimeout: id => scheduled.delete(id), setInterval() {}, console
  };
  runInNewContext(script, context, {filename:`${extension}/content.js`});
  assert.equal(typeof listener, 'function', 'scan listener not registered');
  const scan = () => {let reply;listener({type:'omnigetScan'},null,r=>{reply=r;});return reply;};
  const first = scan().resources;
  assert.ok(firstPaintReads <= 420, `initial scan blocked on ${firstPaintReads} links`);
  const schemaVideo = first.find(r=>r.url===data.contentUrl);
  assert.ok(schemaVideo, 'schema.org extension-less video was missed');
  assert.equal(schemaVideo.kind, 'video');
  assert.equal(schemaVideo.thumbnail, data.thumbnailUrl);
  assert.equal(schemaVideo.duration, 83);
  assert.ok(first.some(r=>r.url===og.content && r.kind==='video'), 'Open Graph video endpoint was missed');
  assert.ok(first.some(r=>r.url.includes('/stream?') && r.kind==='manifest'), 'lazy-loaded HLS endpoint was missed');
  assert.ok(!first.some(r=>r.url.endsWith('/archive.zip')), 'large DOM must be processed incrementally');
  for (let tries=0; tries<20; tries++) {
    const work = [...scheduled.entries()].filter(([,task])=>task.delay===30);
    if (!work.length)break;
    for (const [id,task] of work) {scheduled.delete(id);task.fn();}
  }
  const second = scan().resources;
  assert.ok(second.some(r=>r.url.endsWith('/archive.zip')), 'media links beyond 3000 DOM elements were lost');
  assert.ok(!second.some(r=>r.url.includes('listing?id=')), 'non-media navigation polluted discovery');
  assert.ok(second.length < 20, 'scanner accumulated unrelated resources');
  console.log(`${extension} media intelligence PASS: JSON-LD poster, extension-less video, OpenGraph, incremental scan`);
}
console.log('Desktop intelligence PASS: recovery, ID-safe library actions, command center');
