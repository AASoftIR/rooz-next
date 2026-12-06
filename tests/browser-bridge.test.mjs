/* Deterministic extension tests without Chrome, network, or dependency downloads. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(root, 'extensions/chromium/background.js'), 'utf8');
const callbacks = {};
let online = true, stored = {}, discoveries = [], captures = [], pairCalls = 0;
const wrapListener = name => ({ addListener(fn) { callbacks[name] = fn; } });
const api = {
  runtime: { onInstalled: wrapListener('installed'), onStartup: wrapListener('startup'), onMessage: wrapListener('message'), getURL: p => `chrome-extension://test/${p}` },
  alarms: { create() {}, onAlarm: wrapListener('alarm') },
  contextMenus: { removeAll: async () => {}, create() {}, onClicked: wrapListener('menu') },
  storage: { local: {
    async get(defaults) { return { ...defaults, ...stored }; },
    async set(value) { stored = { ...stored, ...value }; }
  } },
  cookies: { getAll: async () => [] },
  action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
  tabs: {
    async get(id) { return { id, url: 'https://movies.test/watch', title: 'Watch this' }; },
    async query() { return [{ id: 3, url: 'https://movies.test/watch', title: 'Watch this' }]; },
    async sendMessage() { return { ok: true, resources: [] }; },
    onUpdated: wrapListener('updated'), onRemoved: wrapListener('removed')
  },
  webNavigation: { getAllFrames: (_opts, cb) => { const rows = [{ frameId: 0 }]; cb?.(rows); return Promise.resolve(rows); } },
  webRequest: { onBeforeRequest: wrapListener('beforeRequest'), onHeadersReceived: wrapListener('headersReceived') },
  notifications: { create() {} },
  downloads: { onCreated: wrapListener('downloadCreated') }
};
async function fetchMock(url, options = {}) {
  if (!online) throw new Error('ECONNREFUSED');
  const pathname = new URL(url).pathname;
  const payload = options.body ? JSON.parse(options.body) : null;
  let data = { ok: true };
  if (pathname === '/pair') { pairCalls++; data = { ok: true, token: 'local-secret', port: 17991 }; }
  if (pathname === '/discover') { discoveries.push(payload.resources); data = { ok: true, stored: payload.resources.length }; }
  if (pathname === '/capture') { captures.push(payload); data = { ok: true, job_id: 'job-1' }; }
  return { ok: true, status: 200, async json() { return data; } };
}
const context = { chrome: api, console: { warn() {} }, fetch: fetchMock, navigator: { userAgent: 'unit-agent' },
  setTimeout: () => 1, clearTimeout: () => {}, URL, Date, Promise, Map, Set, AbortController };
vm.runInNewContext(`${src}\nglobalThis.testing = {queueResource,flushResources,tabSnapshot,ensurePair,mergeResource,classify,pending};`, context, { filename: 'background.js' });
const { queueResource, flushResources, tabSnapshot, classify, pending } = context.testing;
assert.equal(classify('https://site.test/a.m3u8?key=yes'), 'manifest');
assert.equal(classify('https://site.test/a.mp4'), 'video');
assert.equal(classify('https://site.test/a.pdf'), 'file');
assert.equal(classify('https://site.test/tracker.js'), 'resource');
queueResource(3, { url: 'https://cdn.test/video.mp4', kind: 'video', filename: 'video.mp4', size: 0 });
queueResource(3, { url: 'https://cdn.test/video.mp4', kind: 'video', filename: 'video.mp4', size: 0 });
queueResource(3, { url: 'https://cdn.test/logo.png', kind: 'image' });
assert.equal(tabSnapshot(3).length, 1, 'no duplicates/image noise');
await flushResources(3);
assert.equal(discoveries.length, 1);
assert.equal(discoveries[0].length, 1);
assert.equal(discoveries[0][0].page_url, 'https://movies.test/watch');
await flushResources(3);
assert.equal(discoveries.length, 1, 'do not send unchanged data again');
queueResource(3, { url: 'https://cdn.test/video.mp4', kind: 'video', filename: 'video.mp4', size: 9000 });
assert.equal(tabSnapshot(3)[0].size, 9000, 'enrich metadata');
await flushResources(3);
assert.equal(discoveries.length, 2);
online = false;
queueResource(3, { url: 'https://cdn.test/list.m3u8', kind: 'manifest', filename: 'list.m3u8' });
await flushResources(3);
assert.equal(pending.get(3).size, 1, 'offline resources must remain pending');
online = true;
await flushResources(3);
assert.equal(pending.get(3), undefined, 'successful retry drains the queue');
assert.equal(discoveries.length, 3);
const result = await new Promise(resolve => callbacks.message({ type: 'omnigetCaptureMedia', resource: { url: 'https://cdn.test/list.m3u8', kind: 'manifest', filename: 'list.m3u8' } }, { tab: { id: 3 } }, resolve));
assert.equal(result.ok, true);
assert.equal(captures.length, 1);
assert.equal(captures[0].content_type, 'application/vnd.apple.mpegurl');
const lens = await new Promise(resolve => callbacks.message({ type: 'omnigetGetCandidates' }, {}, resolve));
assert.equal(lens.ok, true);
assert.equal(lens.resources.length, 2);
assert(pairCalls > 0);
console.log('Browser bridge regression PASS: 14 assertions covering classification, dedup, offline queue, authenticated capture, popup candidates');
