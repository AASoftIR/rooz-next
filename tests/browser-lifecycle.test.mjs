/* Simulate MV3 service-worker death/restart, disconnected desktop, old tabs,
   automatic re-pair, and direct browser fallback, without browser/network deps. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const ROOT = path.resolve(import.meta.dirname, '..');

async function suite(browser) {
  const source = fs.readFileSync(path.join(ROOT, 'extensions', browser, 'background.js'), 'utf8');
  const saved = {}, session = {};
  const networkCalls = [], opening = [], browsers = [];
  let online = false, activeBridgePort = 17992, injectionNeeded = true;
  const makeRuntime = () => {
    const listeners = {};
    const listen = key => ({ addListener(callback) { listeners[key] = callback; } });
    const mockApi = {
      runtime: { onInstalled: listen('installed'), onStartup: listen('startup'), onMessage: listen('message'),
        getURL: route => `${browser}-extension://test/${route}`, getManifest: () => ({ version: '0.7.0' }) },
      storage: { local: {
        async get(defaults) { return typeof defaults === 'string' ? { [defaults]: saved[defaults] } : { ...defaults, ...saved }; },
        async set(v) { Object.assign(saved, v); }
      }, session: {
        async get(key) { return { [key]: session[key] }; },
        async set(v) { Object.assign(session, v); }
      } },
      cookies: { async getAll() { return [{ name: 'secret', value: 'do-not-persist' }]; } },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
      notifications: { create() {} },
      alarms: { create() {}, onAlarm: listen('alarm') },
      webRequest: { onBeforeRequest: listen('beforeRequest'), onHeadersReceived: listen('headersReceived') },
      webNavigation: { getAllFrames: (_opts, cb) => { const rows=[{ frameId: 0 }]; cb?.(rows); return Promise.resolve(rows); } },
      contextMenus: { onClicked: listen('menus'), async removeAll() {}, create() {} },
      tabs: { onUpdated: listen('updated'), onRemoved: listen('removed'),
        async get(id) { return { id, url: 'https://example.test/watch', title: 'Fixture' }; },
        async query() { return [{ id: 7, url: 'https://example.test/watch', title: 'Fixture' }]; },
        async create(args) { opening.push(args); return { id: 21 }; },
        async sendMessage() {
          if (injectionNeeded) throw new Error('Receiving end does not exist');
          return { ok: true, resources: [{ url: 'https://cdn.test/film.m3u8', kind: 'manifest' }] };
        }
      },
      scripting: { async executeScript(args) { assert.deepEqual(Array.from(args.target.frameIds), [0]); injectionNeeded = false; } },
      downloads: { onCreated: listen('downloadCreated'),
        async download(args) { browsers.push(args); listeners.downloadCreated({ id: 14, url: args.url }); return 14; },
        async pause() { throw new Error('should never pause browser fallback'); }
      }
    };
    const fetchMock = async (url, options = {}) => {
      const u = new URL(url), obj = options.body ? JSON.parse(options.body) : {};
      if (!online || Number(u.port) !== activeBridgePort) throw new Error('Bridge connection refused');
      if (u.pathname === '/pair') return { ok: true, status: 200, json: async () => ({ ok: true, token: 'new-token', port: activeBridgePort }) };
      assert.equal(obj.token, 'new-token', 'request must authenticate after restart');
      networkCalls.push({ path: u.pathname, data: obj });
      return { ok: true, status: 200, json: async () => ({ ok: true, stored: obj.resources?.length || 0 }) };
    };
    const context = { chrome: mockApi, console: { warn() {} }, fetch: fetchMock,
      navigator: { userAgent: 'test-agent' }, URL, Date, Promise, Map, Set, AbortController,
      setTimeout: () => 1, clearTimeout: () => {} };
    vm.runInNewContext(`${source}\nglobalThis.test = {queueResource,flushResources,persistDiscovery,discoveryReady,tabSnapshot,pending,request};`, context);
    return { ...context.test, listeners, mockApi };
  };

  // First browser worker discovers resources while the desktop is closed.
  let worker = makeRuntime();
  await worker.discoveryReady;
  for (let i = 0; i < 130; i++) worker.queueResource(7, {
    url: `https://cdn.test/a${i}.mp4`, kind: 'video', filename: `a${i}.mp4`
  });
  assert.equal(worker.tabSnapshot(7).length, 130);
  await worker.flushResources(7);
  assert.equal(worker.pending.get(7).size, 130);
  await worker.persistDiscovery();
  const serialized = JSON.stringify(session);
  assert(!serialized.includes('do-not-persist') && !serialized.includes('cookie'), 'no cookie serialization');
  assert(serialized.includes('a0.mp4'));


  // Simulate Chromium terminating the service worker and restarting it.
  worker = makeRuntime();
  await worker.discoveryReady;
  assert.equal(worker.tabSnapshot(7).length, 130, 'recover media from session storage');
  assert.equal(worker.pending.get(7).size, 130, 'recover unsent deliveries');
  online = true;
  await worker.flushResources(7);
  assert.equal(networkCalls.filter(x => x.path === '/discover').at(-1).data.resources.length, 120);
  await worker.flushResources(7);
  assert.equal(networkCalls.filter(x => x.path === '/discover').at(-1).data.resources.length, 10);
  assert.equal(worker.pending.get(7), undefined, 'no lost tail or infinite retries');
  assert.equal(saved.bridge, 'http://127.0.0.1:17992', 'bridge port recovery');
  worker.queueResource(7, { url: 'https://cdn.test/poster.mp4', kind: 'video',
    thumbnail: 'https://cdn.test/poster.jpg', duration: 133 });
  worker.queueResource(7, { url: 'https://cdn.test/evil.mp4', kind: 'video',
    thumbnail: 'javascript:alert(1)' });
  assert.equal(worker.tabSnapshot(7).find(x => x.url.endsWith('poster.mp4')).thumbnail, 'https://cdn.test/poster.jpg');
  assert.equal(worker.tabSnapshot(7).find(x => x.url.endsWith('evil.mp4')).thumbnail, '', 'unsafe thumbnails rejected at ingestion');
  await worker.persistDiscovery();
  const afterImage = makeRuntime(); await afterImage.discoveryReady;
  assert.equal(afterImage.tabSnapshot(7).find(x => x.url.endsWith('poster.mp4')).duration, 133);
  assert.equal(afterImage.tabSnapshot(7).find(x => x.url.endsWith('poster.mp4')).thumbnail, 'https://cdn.test/poster.jpg');

  // An existing tab without a content script gets it injected automatically.
  let result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetGetCandidates' }, {}, resolve));
  assert(result.ok && result.respondingFrames === 1 && result.resources.some(r => r.url.endsWith('film.m3u8')));

  // Opening Media Lens must keep source tab identity even if new tab is active.
  // Toolbar popups have no sender.tab. Full-tab view must still resolve the
  // active source tab and not fail with 'No source tab'.
  result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetOpenMediaLens' }, {}, resolve));
  assert.equal(result.ok, true, 'toolbar should open Media Lens for active web tab');
  assert.match(opening.at(-1).url, /tabId=7$/, 'Media Lens must preserve source tab');
  // Existing explicit-tab path must continue working.
  result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetOpenMediaLens' }, { tab: { id: 7 } }, resolve));
  assert(result.ok && opening.at(-1).url.includes('tabId=7'));

  // Popup diagnostics without an explicit tabId must inspect the active tab,
  // not report a misleading zero when active-tab media is present.
  result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetDoctor' }, {}, resolve));
  assert(result.ok && result.connected && result.candidates >= 130, 'doctor uses active tab candidate count');

  // Browser fallback must not bounce back into the OmniGet take-over handler.
  result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetBrowserDownload',
    resource: { url: 'https://cdn.test/music.mp3', kind: 'audio' } }, {}, resolve));
  assert(result.ok && browsers.length === 1 && browsers[0].saveAs === true);
  result = await new Promise(resolve => worker.listeners.message({ type: 'omnigetBrowserDownload',
    resource: { url: 'https://cdn.test/movie.m3u8', kind: 'manifest' } }, {}, resolve));
  assert.equal(result.ok, false, 'stream manifests cannot be saved as playable videos');

  // Discovery must never ship cookies, even though the browser can read them.
  assert(networkCalls.filter(x => x.path === '/discover').every(call =>
    call.data.resources.every(row => row.cookies === '')), 'no background cookie leaks');
  console.log(`${browser} lifecycle PASS: 130 recovered, two-batch delivery, re-pair, reinjection, source-tab popup, safe fallback, secret-free discovery`);
}
for (const browser of ['chromium','firefox']) await suite(browser);
