const api = globalThis.browser ?? chrome;

const defaults = {
  bridge: "http://127.0.0.1:17991",
  token: "",
  captureMode: "ask",
  eraseBrowserEntry: true,
  notifications: true,
  ignoreSmallBytes: 0,
  ignoredExtensions: "crdownload,part,tmp",
  discoveryEnabled: true,
  mediaRadar: true,
  inlineButtons: true,
  shareCookies: false,
  rememberDiscovery: true
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pending = new Map();
const timers = new Map();
const tabCounts = new Map();
const tabRevisions = new Map();
const tabResources = new Map(); // Stable per-tab cache; pending is the unsent delta.
const backoff = new Map();
const browserDownloadBypass = new Map(); // URLs explicitly sent to the native browser by the user.
const IMPORTANT = new Set(["manifest", "video", "audio", "file"]);

// MV3 workers are ephemeral. Session storage holds non-secret discovery metadata;
// credentials and authentication headers never enter the discovery cache.
const SESSION_KEY = "omniget:radar-cache-v2";
const CACHE_MAX_AGE_MS = 90 * 60 * 1000;
const MAX_TABS = 12;
const MAX_ITEMS_PER_TAB = 160;
let persistTimer = null;
// Never fall back to persistent local storage for signed media URLs.
const volatileStorage = () => api.storage.session;
let pairingFlight = null;
const flushing = new Map();
const badgeTimers = new Map();
function localBridge(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port && !u.username && !u.password &&
        u.pathname === '/' && !u.search && !u.hash) return u.origin;
  } catch {}
  return null;
}
async function bridgeJson(bridge, path, options = {}, timeoutMs = 5000) {
  const base = localBridge(bridge);
  if (!base) throw new Error('Bridge must be http://127.0.0.1:PORT');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`${base}${path}`, { ...options, cache:'no-store', redirect:'error', credentials:'omit', signal:controller.signal });
    const j = await r.json().catch(() => ({}));
    return {r,j};
  } finally { clearTimeout(timer); }
}
function validThumbnail(raw) {
  if (typeof raw !== 'string' || raw.length > 14000) return '';
  if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,13500}$/.test(raw)) return raw;
  try { const u = new URL(raw); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; }
  catch { return ''; }
}
function isYoutubePage(raw) {
  try { const u = new URL(raw); return (u.hostname === 'youtu.be' && /^\/[\w-]{11}(?:\/|$)/.test(u.pathname)) ||
    /(^|\.)youtube\.com$/.test(u.hostname) && (u.pathname === '/watch' && /^[\w-]{11}$/.test(u.searchParams.get('v') || '') || /^\/(shorts|live|embed)\/[\w-]{11}/.test(u.pathname)); }
  catch { return false; }
}
function safeRow(row) {
  if (!row || typeof row.url !== "string" || row.url.length > 8192) return null;
  try { const u = new URL(row.url); if (!['http:','https:'].includes(u.protocol) || u.username || u.password) return null; } catch { return null; }
  const kind = IMPORTANT.has(row.kind) ? row.kind : classify(row.url, row.mime || "", row.request_type || "");
  if (!IMPORTANT.has(kind)) return null;
  const str = (x, n) => String(x || "").slice(0, n);
  return { url: str(row.url, 8192), kind, mime: str(row.mime, 180), filename: str(row.filename, 320),
    source: str(row.source, 80), size: Math.min(9e15, Math.max(0, Number(row.size) || 0)),
    page_url: str(row.page_url, 8192), page_title: str(row.page_title, 300),
    referrer: str(row.referrer, 8192), request_type: str(row.request_type, 35),
    thumbnail: validThumbnail(row.thumbnail), duration: Math.min(86400, Math.max(0, Number(row.duration) || 0)) };
}
async function restoreDiscovery() {
  try {
    if (!(await cfg()).rememberDiscovery || !volatileStorage()) return;
    const data = (await volatileStorage().get(SESSION_KEY))?.[SESSION_KEY];
    if (!data || Date.now() - Number(data.at || 0) > CACHE_MAX_AGE_MS) return;
    for (const [id, info] of Object.entries(data.tabs || {}).slice(0, MAX_TABS)) {
      const tabId = Number(id);
      if (!Number.isInteger(tabId) || tabId < 0) continue;
      let cache = tabResources.get(tabId);
      if (!cache) { cache = new Map(); tabResources.set(tabId, cache); }
      for (const raw of (Array.isArray(info.resources) ? info.resources : []).slice(-MAX_ITEMS_PER_TAB)) {
        const row = safeRow(raw);
        if (row && !cache.has(row.url)) cache.set(row.url, row);
      }
      if (cache.size) {
        tabCounts.set(tabId, cache.size);
        void setBadge(tabId, cache.size);
      }
      if (Array.isArray(info.unsent)) {
        const map = pending.get(tabId) || new Map();
        for (const url of info.unsent.slice(-MAX_ITEMS_PER_TAB)) {
          const row = cache.get(url);
          if (row && !map.has(url)) map.set(url, row);
        }
        if (map.size) pending.set(tabId, map);
      }
    }
  } catch (error) { console.warn("OmniGet recovery cache unavailable", error); }
}
function persistSoon() {
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => { persistTimer = null; void persistDiscovery(); }, 240);
}
async function persistDiscovery() {
  if (!volatileStorage()) return;
  if (!(await cfg()).rememberDiscovery) { await volatileStorage().set({[SESSION_KEY]:null}); return; }
  const tabs = {};
  for (const [id, cache] of [...tabResources].slice(-MAX_TABS)) {
    const resources = [...cache.values()].slice(-MAX_ITEMS_PER_TAB).map(safeRow).filter(Boolean);
    tabs[id] = { resources, unsent: [...(pending.get(id)?.keys() || [])].slice(-MAX_ITEMS_PER_TAB) };
  }
  try { await volatileStorage().set({ [SESSION_KEY]: { at: Date.now(), tabs } }); }
  catch (error) { console.warn("OmniGet could not persist resource list", error); }
}
const discoveryReady = restoreDiscovery();
// Older releases could fall back to disk; remove that legacy copy.
void api.storage.local.set({[SESSION_KEY]:null}).catch(()=>{});

function rank(row) { return ({ manifest: 5, video: 4, audio: 3, file: 2, image: 1 }[row.kind] || 0); }
function mergeResource(old, row) {
  if (!old) return { ...row, thumbnail: validThumbnail(row.thumbnail), duration: Math.min(86400, Math.max(0, Number(row.duration) || 0)) };
  return {
    ...old, ...row,
    kind: rank(row) >= rank(old) ? row.kind : old.kind,
    mime: row.mime || old.mime || "",
    filename: row.filename || old.filename || "",
    size: Math.max(Number(old.size || 0), Number(row.size || 0)),
    page_url: row.page_url || old.page_url || "",
    page_title: row.page_title || old.page_title || "",
    thumbnail: validThumbnail(row.thumbnail) || old.thumbnail || "",
    duration: Number(row.duration) || Number(old.duration) || 0
  };
}
function resourceSignature(r) { return `${r.kind}|${r.mime || ""}|${r.filename || ""}|${Number(r.size || 0)}|${r.thumbnail || ""}|${r.duration || 0}`; }
function tabSnapshot(tabId) { return [...(tabResources.get(tabId)?.values() || [])].sort((a, b) => rank(b) - rank(a)); }

async function cfg() {
  const c = { ...defaults, ...(await api.storage.local.get(defaults)) };
  if (!localBridge(c.bridge)) { c.bridge = defaults.bridge; c.token = ''; }
  else c.bridge = localBridge(c.bridge);
  return c;
}

function basename(path = "") {
  try { return decodeURIComponent(path.split(/[\\/]/).filter(Boolean).pop() || ""); }
  catch { return path.split(/[\\/]/).filter(Boolean).pop() || ""; }
}

function classify(url, mime = "", requestType = "") {
  const clean = (url || "").split(/[?#]/)[0].toLowerCase();
  const ext = (clean.match(/\.([a-z0-9]{1,10})$/) || [])[1] || "";
  const m = (mime || "").toLowerCase();
  if (ext === "m3u8" || ext === "mpd" || m.includes("mpegurl") || m.includes("dash+xml")) return "manifest";
  if (m.startsWith("video/") || ["mp4","mkv","webm","mov","m4v","ts","m4s","avi"].includes(ext)) return "video";
  if (m.startsWith("audio/") || ["mp3","m4a","aac","flac","ogg","opus","wav"].includes(ext)) return "audio";
  if (m.startsWith("image/") || ["jpg","jpeg","png","gif","webp","svg","avif"].includes(ext)) return "image";
  if (["pdf","zip","7z","rar","tar","gz","xz","zst","iso","apk","exe","msi","deb","rpm","appimage","doc","docx","xls","xlsx","ppt","pptx","epub","torrent"].includes(ext) || m.includes("octet-stream") || m.includes("application/pdf") || m.includes("application/zip")) return "file";
  if (requestType === "media") return "video";
  if (requestType === "object") return "file";
  return "resource";
}

function isMediaSegment(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    // Avoid thousands of HLS/DASH fragments masquerading as full videos.
    return /\.(?:m4s|cmfa|cmfv)$/.test(path) || /(?:seg(?:ment)?|chunk|frag(?:ment)?|part)[\/_-]?\d+\.ts$/.test(path);
  } catch { return false; }
}
function notify(title, message) {
  cfg().then(c => {
    if (!c.notifications) return;
    try {
      api.notifications.create({
        type: "basic",
        iconUrl: api.runtime.getURL("icon-128.png"),
        title,
        message: String(message).slice(0, 220)
      });
    } catch {}
  });
}

async function setBadge(tabId, count) {
  if (!api.action || tabId == null || tabId < 0) return;
  try {
    await api.action.setBadgeBackgroundColor({ tabId, color: "#6f5cff" });
    await api.action.setBadgeText({ tabId, text: count > 0 ? String(Math.min(count, 99)) : "" });
    await api.action.setTitle({ tabId, title: count > 0 ? `OmniGet · ${count} downloadable resource(s) seen` : "OmniGet" });
  } catch {}
}

function bumpBadge(tabId) {
  const next = (tabCounts.get(tabId) || 0) + 1;
  tabCounts.set(tabId, next);
  void setBadge(tabId, next);
}

async function ensurePair(force = false) {
  const c = await cfg();
  if (c.token && !force) return c;
  if (pairingFlight) return pairingFlight;
  pairingFlight = findPair(c).finally(() => { pairingFlight = null; });
  return pairingFlight;
}
async function findPair(c) {
  const candidates = [...new Set([c.bridge, defaults.bridge, ...Array.from({length:9}, (_,i)=>`http://127.0.0.1:${17992+i}`)])].filter(localBridge);
  // Never send the saved token to other candidate ports: they may belong to unrelated local services.
  if (c.token) {
    for (const bridge of [c.bridge].filter(localBridge)) {
      try {
        const {r,j} = await bridgeJson(bridge,'/heartbeat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:c.token})},1000);
        if (r.ok && j.ok === true) { await api.storage.local.set({bridge}); return {...c,bridge}; }
      } catch {}
    }
  }
  let denied = false;
  for (const bridge of candidates) {
    try {
      const {r,j} = await bridgeJson(bridge,'/pair',{},1000);
      if (r.status === 403) { denied = true; continue; }
      if (!r.ok || typeof j.token !== 'string' || !j.token || j.token.length > 256) continue;
      const patch = {token:j.token,bridge};
      await api.storage.local.set(patch);
      return {...c,...patch};
    } catch {}
  }
  throw new Error(denied ? 'Pairing locked: open Web / IDM → Extension / pairing → Allow one pairing in OmniGet.' : 'OmniGet local bridge not found. Start OmniGet and allow pairing.');
}

async function heartbeat() {
  try { await request("/heartbeat", {}); } catch {}
}

async function requestOnce(c, path, payload, method = "POST") {
  const options = { method, headers: { "Content-Type": "application/json" } };
  if (payload && method !== "GET") options.body = JSON.stringify({ ...payload, token: c.token });
  return bridgeJson(c.bridge,path,options);
}

async function request(path, payload, method = "POST") {
  let c = await ensurePair(false);
  let r, j;
  try { ({ r, j } = await requestOnce(c, path, payload, method)); }
  catch {
    // A lost reply to a mutation is ambiguous. Do not create a second job.
    if (["/capture", "/offer"].includes(path)) throw new Error("Capture delivery uncertain; check desktop queue before retrying");
    c = await ensurePair(true);
    ({ r, j } = await requestOnce(c, path, payload, method));
  }
  if (r.status === 401 || r.status === 403) {
    c = await ensurePair(true);
    ({ r, j } = await requestOnce(c, path, payload, method));
  }
  if (!r.ok || j.ok === false) throw new Error(j.error || `OmniGet bridge returned ${r.status}`);
  return j;
}

async function cookiesFor(url) {
  if (!(await cfg()).shareCookies) return "";
  try {
    const rows = await api.cookies.getAll({ url });
    return rows.map(x => `${x.name}=${x.value}`).join("; ");
  } catch { return ""; }
}

async function payloadFor(item, overrideUrl = "") {
  const url = overrideUrl || item.finalUrl || item.url;
  let pageUrl = item.referrer || "", pageTitle = "";
  try {
    if (item.tabId >= 0) {
      const tab = await api.tabs.get(item.tabId);
      pageUrl = tab?.url || pageUrl;
      pageTitle = tab?.title || "";
    }
  } catch {}
  return {
    url,
    filename: basename(item.filename || new URL(url).pathname),
    referrer: item.referrer || pageUrl,
    cookies: await cookiesFor(url),
    user_agent: navigator.userAgent,
    list_id: null,
    content_type: item.mime || "",
    size: Number(item.totalBytes || 0),
    page_url: pageUrl,
    page_title: pageTitle
  };
}

async function directCapture(item, overrideUrl = "") { return request("/capture", await payloadFor(item, overrideUrl)); }
async function offerCapture(item) {
  const offered = await request("/offer", await payloadFor(item));
  if (!offered.capture_id) throw new Error("OmniGet did not return a capture id");
  return offered.capture_id;
}

async function pollDecision(id, timeoutMs = 120000) {
  let c = await ensurePair(false);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(400);
    try {
      const j = await request('/status',{id});
      if (["accepted", "rejected"].includes(j.status)) return j;
      if (j.status === "missing") return { status: "expired" };
    } catch (e) { return { status: "offline", error: String(e) }; }
  }
  return { status: "timeout" };
}

function isBridgeRequest(raw) {
  try { const u = new URL(raw); return u.hostname === '127.0.0.1' && Number(u.port)>=17991 && Number(u.port)<=18000; } catch { return false; }
}
function ignored(item, c) {
  const url = item.finalUrl || item.url || "";
  if (!/^https?:/i.test(url)) return true;
  // Do not accidentally intercept the OmniGet bridge itself, but permit
  // ordinary loopback development files (including the bundled browser lab).
  try {
    const source = new URL(url);
    if (["127.0.0.1", "localhost"].includes(source.hostname) &&
        Number(source.port) >= 17991 && Number(source.port) <= 18000) return true;
  } catch { return true; }
  const name = basename(item.filename || "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : "";
  const bad = String(c.ignoredExtensions || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  return !!(ext && bad.includes(ext)) || (Number(c.ignoreSmallBytes || 0) > 0 && Number(item.totalBytes || 0) > 0 && Number(item.totalBytes) < Number(c.ignoreSmallBytes));
}

async function getDownload(id, fallback) {
  try { const found = await api.downloads.search({ id }); return found?.[0] || fallback; }
  catch { return fallback; }
}

// Browser download events can arrive before Chromium/Firefox has populated the
// final URL, filename, MIME and content length.  Asking OmniGet immediately with
// that half-filled object was one reason the IDM-style offer window looked
// vague or captured the wrong URL.  Briefly hydrate while Ask mode is already
// paused, then hand the richest snapshot to OmniGet.
async function hydrateDownload(id, fallback, maxMs = 900) {
  let best = fallback || {};
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    const current = await getDownload(id, best);
    best = { ...best, ...current };
    const url = best.finalUrl || best.url || "";
    const hasName = !!basename(best.filename || "");
    const hasUsefulMeta = hasName && (Number(best.totalBytes || 0) > 0 || !!best.mime);
    if (url && hasUsefulMeta) break;
    await sleep(80);
  }
  return best;
}
async function safePause(id) {
  try { await api.downloads.pause(id); return true; }
  catch { await sleep(75); try { await api.downloads.pause(id); return true; } catch { return false; } }
}
async function safeResume(id) { try { await api.downloads.resume(id); } catch {} }
async function safeCancel(id, erase) {
  try { await api.downloads.cancel(id); } catch {}
  if (erase) { try { await api.downloads.erase({ id }); } catch {} }
}

function queueResource(tabId, row) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  row = safeRow(row);
  if (!row) return;
  let cache = tabResources.get(tabId);
  if (!cache) {
    while (tabResources.size >= MAX_TABS) forgetTab(tabResources.keys().next().value);
    cache = new Map(); tabResources.set(tabId, cache);
  }
  const old = cache.get(row.url);
  const merged = mergeResource(old, { ...row, kind: row.kind || classify(row.url, row.mime, row.request_type) });
  if (old && resourceSignature(old) === resourceSignature(merged)) return;
  cache.delete(row.url);
  cache.set(row.url, merged);
  while (cache.size > MAX_ITEMS_PER_TAB) cache.delete(cache.keys().next().value);
  tabRevisions.set(tabId, (tabRevisions.get(tabId) || 0) + 1);
  tabCounts.set(tabId, cache.size);
  if (!badgeTimers.has(tabId)) badgeTimers.set(tabId,setTimeout(()=>{
    badgeTimers.delete(tabId); void setBadge(tabId,tabCounts.get(tabId)||0);
  },180));
  let map = pending.get(tabId);
  if (!map) { map = new Map(); pending.set(tabId, map); }
  map.set(row.url, merged);
  while (map.size > MAX_ITEMS_PER_TAB) map.delete(map.keys().next().value);
  persistSoon();
  // Do not keep postponing discovery on a constantly streaming page.
  if (!timers.has(tabId)) timers.set(tabId, setTimeout(() => {timers.delete(tabId);void flushResources(tabId);}, 500));
}

function forgetTab(tabId) {
  pending.delete(tabId); tabResources.delete(tabId); tabCounts.delete(tabId); tabRevisions.delete(tabId);
  backoff.delete(tabId); clearTimeout(timers.get(tabId)); timers.delete(tabId);
  clearTimeout(badgeTimers.get(tabId)); badgeTimers.delete(tabId); void setBadge(tabId,0);
}
function flushResources(tabId) {
  if (flushing.has(tabId)) return flushing.get(tabId);
  const flight = flushTab(tabId).finally(()=>flushing.delete(tabId));
  flushing.set(tabId,flight); return flight;
}
async function flushTab(tabId) {
  await discoveryReady;
  const c = await cfg();
  if (!c.discoveryEnabled) return;
  const cacheRef = tabResources.get(tabId);
  const map = pending.get(tabId);
  if (!map?.size) return;
  pending.delete(tabId);
  clearTimeout(timers.get(tabId)); timers.delete(tabId);
  const batch = [];
  let budget = 0;
  for (const raw of map.values()) {
    const cost = JSON.stringify(raw).length * 6 + 6000;
    if (batch.length && (batch.length >= 120 || budget + cost > 1500000)) break;
    batch.push(raw); budget += cost;
  }
  const remaining = [...map.values()].slice(batch.length);
  if (remaining.length) pending.set(tabId, new Map(remaining.map(r => [r.url, r])));
  let tab = {};
  try { tab = await api.tabs.get(tabId) || {}; } catch {}
  const rows = batch.map(raw => ({ ...raw, thumbnail: "",
    tab_id: tabId, page_url: raw.page_url || String(tab.url || "").slice(0, 512), page_title: raw.page_title || String(tab.title || "").slice(0, 256),
    user_agent: String(navigator.userAgent || "").slice(0, 512), referrer: raw.referrer || raw.page_url || String(tab.url || "").slice(0, 512),
    cookies: "", // Never store browsing session credentials during passive discovery.
    filename: raw.filename || basename(new URL(raw.url).pathname), size: Number(raw.size || 0)
  }));
  try {
    await request("/discover", { resources: rows });
    if (tabResources.get(tabId) !== cacheRef) return;
    backoff.delete(tabId);
    persistSoon();
    if (pending.get(tabId)?.size) {
      clearTimeout(timers.get(tabId));
      timers.set(tabId, setTimeout(() => void flushResources(tabId), 700));
    }
  } catch (e) {
    if (tabResources.get(tabId) !== cacheRef) return;
    const current = pending.get(tabId) || new Map();
    for (const r of batch) if (!current.has(r.url)) current.set(r.url, r);
    while (current.size > MAX_ITEMS_PER_TAB) current.delete(current.keys().next().value);
    pending.set(tabId, current);
    persistSoon();
    const delay = Math.min(30000, (backoff.get(tabId) || 1000) * 2);
    backoff.set(tabId, delay);
    console.warn("OmniGet offline; candidates retained");
    clearTimeout(timers.get(tabId));
    timers.set(tabId, setTimeout(() => void flushResources(tabId), delay));
  }
}

async function frameIds(tabId) {
  if (!api.webNavigation?.getAllFrames) return [0];
  try {
    let rows;
    if (typeof globalThis.browser !== "undefined") rows = await api.webNavigation.getAllFrames({ tabId });
    else rows = await new Promise(resolve => api.webNavigation.getAllFrames({ tabId }, value => resolve(value || [])));
    const ids = [...new Set((rows || []).map(x => Number(x.frameId)).filter(Number.isFinite))];
    return ids.length ? ids : [0];
  } catch { return [0]; }
}

async function scanTab(tabId, focus = false) {
  try {
    await discoveryReady;
    const seen = new Map();
    let respondingFrames = 0;
    for (const frameId of await frameIds(tabId)) {
      try {
        let response;
        try { response = await api.tabs.sendMessage(tabId, { type: "omnigetScan" }, { frameId }); }
        catch (firstError) {
          // Existing tabs opened before extension installation have no content script.
          if (!api.scripting?.executeScript) throw firstError;
          await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ["content.js"] });
          response = await api.tabs.sendMessage(tabId, { type: "omnigetScan" }, { frameId });
        }
        if (response?.ok) respondingFrames++;
        for (const r of response?.resources || []) {
          if (!r?.url) continue;
          const key = `${r.url}|${r.mime || ""}`;
          if (!seen.has(key)) seen.set(key, r);
        }
      } catch {}
    }
    for (const r of seen.values()) queueResource(tabId, r);
    // Local discovery must NEVER wait for desktop pairing or network retries.
    void flushResources(tabId);
    let tab = {};
    try { tab = await api.tabs.get(tabId) || {}; } catch {}
    if (focus) {
      try { await request("/focus", { page: "browser", page_url: tab.url || "" }); }
      catch (e) { console.warn("OmniGet is offline; local Media Lens results remain available", e); }
    }
    return { ok: true, count: tabSnapshot(tabId).length, resources: tabSnapshot(tabId), respondingFrames,
      hint: respondingFrames ? "" : "No content script responded. Reload the page, or check site permissions/restricted browser pages; network detection may still work." };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

async function installMenus() {
  try { await api.contextMenus.removeAll(); } catch {}
  const menus = [
    ["omniget-link", "Download link with OmniGet", ["link"]],
    ["omniget-media", "Download media with OmniGet", ["image","video","audio"]],
    ["omniget-page", "Download page with OmniGet", ["page"]],
    ["omniget-selection", "Find links in selection with OmniGet", ["selection"]],
    ["omniget-scan", "Find downloadable content with OmniGet", ["page"]],
    ["omniget-smart", "Smart-analyze page in OmniGet", ["page"]]
  ];
  for (const [id, title, contexts] of menus) { try { api.contextMenus.create({ id, title, contexts }); } catch {} }
}

api.runtime.onInstalled.addListener(() => { void installMenus(); void ensurePair(false).then(() => heartbeat()).catch(() => {}); try { api.alarms.create("omniget-heartbeat", { periodInMinutes: 0.5 }); } catch {} });
if (api.runtime.onStartup) api.runtime.onStartup.addListener(() => { void ensurePair(false).then(() => heartbeat()).catch(() => {}); try { api.alarms.create("omniget-heartbeat", { periodInMinutes: 0.5 }); } catch {} });
if (api.alarms?.onAlarm) api.alarms.onAlarm.addListener(alarm => { if (alarm.name === "omniget-heartbeat") { void heartbeat(); for (const tabId of pending.keys()) void flushResources(tabId); } });

api.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === "omniget-selection") {
      if (!tab?.id) throw new Error("No active page");
      const response = await api.tabs.sendMessage(tab.id, { type: "omnigetSelection", selectionText: info.selectionText || "" });
      for (const r of response?.resources || []) queueResource(tab.id, r);
      await flushResources(tab.id);
      await request("/focus", { page: "browser", page_url: tab.url || "" });
      notify("Selection scanned", `${response?.resources?.length || 0} candidate link(s)`);
      return;
    }
    if (info.menuItemId === "omniget-scan" || info.menuItemId === "omniget-smart") {
      if (tab?.id) await scanTab(tab.id, true);
      if (info.menuItemId === "omniget-smart" && tab?.url) await request("/focus", { page: "browser", page_url: tab.url });
      return;
    }
    const url = info.linkUrl || info.srcUrl || info.pageUrl;
    if (!url) return;
    await request("/capture", {
      url, filename: "", referrer: info.pageUrl || "", cookies: await cookiesFor(url),
      user_agent: navigator.userAgent, list_id: null, page_url: info.pageUrl || "", page_title: tab?.title || ""
    });
    notify("Sent to OmniGet", url);
  } catch (e) { notify("OmniGet error", String(e.message || e)); }
});

api.downloads.onCreated.addListener(async created => {
  const url = created?.url || created?.finalUrl || "";
  const bypassedAt = browserDownloadBypass.get(url);
  if (bypassedAt && Date.now() - bypassedAt < 45000) {
    browserDownloadBypass.delete(url);
    return; // Never re-intercept an intentional browser fallback download.
  }
  const c = await cfg();
  if (c.captureMode === "off") return;

  // IDM-like Ask mode: pause immediately so the browser does not race OmniGet.
  const paused = c.captureMode === "ask" ? await safePause(created.id) : false;
  const item = await hydrateDownload(created.id, created, c.captureMode === "ask" ? 900 : 450);
  if (ignored(item, c)) { if (paused) await safeResume(item.id); return; }

  if (c.captureMode === "auto") {
    try {
      await directCapture(item);
      await safeCancel(item.id, c.eraseBrowserEntry);
      notify("Captured by OmniGet", basename(item.filename) || item.url);
    } catch (e) { console.warn("OmniGet auto capture skipped", e); }
    return;
  }

  try {
    const captureId = await offerCapture(item);
    const decision = await pollDecision(captureId);
    if (decision.status === "accepted") {
      await safeCancel(item.id, c.eraseBrowserEntry);
      notify("Download moved to OmniGet", basename(item.filename) || item.url);
    } else {
      if (paused) await safeResume(item.id);
      if (decision.status !== "rejected") console.warn("OmniGet capture decision ended with", decision);
    }
  } catch (e) {
    if (paused) await safeResume(item.id);
    console.warn("OmniGet ask capture failed; browser download resumed", e);
  }
});

if (api.webRequest?.onBeforeRequest) {
  api.webRequest.onBeforeRequest.addListener(details => {
    if (details.tabId < 0 || isMediaSegment(details.url) || (details.method && details.method !== "GET") || isBridgeRequest(details.url)) return;
    const kind = classify(details.url, "", details.type || "");
    if (kind !== "resource" || details.type === "media") {
      queueResource(details.tabId, {
        url: details.url, mime: "", size: 0, kind, request_type: details.type || "",
        source: "network-request", filename: basename((() => { try { return new URL(details.url).pathname; } catch { return details.url; } })())
      });
    }
  }, { urls: ["<all_urls>"] });
}

if (api.webRequest?.onHeadersReceived) {
  api.webRequest.onHeadersReceived.addListener(details => {
    if (details.tabId < 0 || isMediaSegment(details.url) || (details.method && details.method !== "GET") || isBridgeRequest(details.url) || (details.statusCode && (details.statusCode < 200 || details.statusCode >= 300))) return;
    const headers = {};
    for (const h of details.responseHeaders || []) headers[String(h.name || "").toLowerCase()] = h.value || "";
    const mime = (headers["content-type"] || "").split(";", 1)[0];
    const size = Number(headers["content-length"] || 0);
    const disposition = headers["content-disposition"] || "";
    let filename = "";
    const m = disposition.match(/filename\*?=(?:UTF-8''|\")?([^\";]+)/i);
    if (m) { try { filename = decodeURIComponent(m[1].replace(/^\"|\"$/g, "")); } catch { filename = m[1]; } }
    let kind = classify(details.url, mime, details.type || "");
    if (/attachment/i.test(disposition) && kind === "resource") kind = "file";
    if (kind !== "resource" || (size > 65536 && /attachment/i.test(disposition)) || details.type === "media") {
      queueResource(details.tabId, {
        url: details.url, mime, size, kind, request_type: details.type || "", source: "network-header",
        filename: filename || basename((() => { try { return new URL(details.url).pathname; } catch { return details.url; } })())
      });
    }
  }, { urls: ["<all_urls>"] }, ["responseHeaders"]);
}

api.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    forgetTab(tabId); persistSoon();
  }
});
api.tabs.onRemoved.addListener(tabId => { forgetTab(tabId); persistSoon(); });

api.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'omnigetForgetDiscovery') {
    if (sender.url && /^https?:/i.test(sender.url)) {reply({ok:false});return false;}
    (async()=>{await discoveryReady;for(const id of [...tabResources.keys()])forgetTab(id);
      if(volatileStorage())await volatileStorage().set({[SESSION_KEY]:null});reply({ok:true});})().catch(()=>reply({ok:false}));
    return true;
  }
  if (msg?.type === "omnigetGetCachedCandidates") {
    const id = Number(msg.tabId ?? sender.tab?.id);
    const resources = Number.isInteger(id) && id >= 0 ? tabSnapshot(id) : [];
    reply?.({ ok: true, resources, revision: tabRevisions.get(id) || 0 });
    return false;
  }
  if (msg?.type === "omnigetResources") {
    for (const r of (Array.isArray(msg.resources) ? msg.resources.slice(0,160) : [])) queueResource(sender.tab?.id ?? msg.tabId ?? 0, r);
    reply?.({ ok: true });
    return false;
  }
  if (msg?.type === "ping") {
    (async () => {
      try {
        await request("/heartbeat", {}); // Authenticated check, not just an open /ping.
        const c = await cfg(); // May have changed during automatic re-pair.
        const {r,j} = await bridgeJson(c.bridge,"/ping");
        reply({ ok: r.ok, paired: !!c.token, detail: j });
      } catch (e) { reply({ ok: false, error: String(e) }); }
    })();
    return true;
  }
  if (msg?.type === "pair") {
    (async () => { try { const c = await ensurePair(true); reply({ ok: true, bridge: c.bridge }); } catch (e) { reply({ ok: false, error: String(e) }); } })();
    return true;
  }
  if (msg?.type === "omnigetBrowserDownload") {
    (async () => {
      let url = "";
      try {
        const resource = msg.resource || {};
        url = new URL(resource.url || "").href;
        if (!/^https?:\/\//i.test(url)) throw new Error("Only HTTP(S) files can be saved");
        if (resource.kind === "manifest" || isYoutubePage(url) || /\.(m3u8|mpd)(?:$|[?#])/i.test(url)) {
          throw new Error("This is a stream or video page, not a direct file; send it to OmniGet's yt-dlp engine.");
        }
        browserDownloadBypass.set(url, Date.now());
        const id = await api.downloads.download({ url, saveAs: true, conflictAction: "uniquify" });
        reply({ ok: true, id });
      } catch (e) { browserDownloadBypass.delete(url); reply({ ok: false, error: String(e?.message || e) }); }
    })();
    return true;
  }
  if (msg?.type === "omnigetCaptureMedia") {
    (async () => {
      try {
        const item = msg.resource || {};
        const url = new URL(item.url || "");
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only direct HTTP(S) media can be downloaded. Use Scan for blob/DRM players.");
        const isManifest = item.kind === "manifest" || /\.(m3u8|mpd)(?:$|[?#])/i.test(url.href);
        const result = await request("/capture", {
          url: url.href, filename: item.filename || basename(url.pathname) || "video",
          referrer: item.referrer || item.page_url || sender.tab?.url || "",
          cookies: await cookiesFor(url.href), user_agent: navigator.userAgent,
          content_type: isManifest ? (/\.mpd(?:$|[?#])/i.test(url.href) ? "application/dash+xml" : "application/vnd.apple.mpegurl") : (item.mime || (item.kind === "video" ? "video/mp4" : "")),
          page_url: item.page_url || sender.tab?.url || "",
          page_title: item.page_title || sender.tab?.title || ""
        });
        reply({ ok: true, result });
      } catch (e) { reply({ ok: false, error: String(e?.message || e) }); }
    })();
    return true;
  }
  if (msg?.type === "omnigetOpenMediaLens") {
    (async () => {
      try {
        // Toolbar popups have no sender.tab. Retain an explicit source ID in
        // full-tab mode, or resolve the current browser tab in the toolbar.
        let tabId = Number.isInteger(msg.tabId) && msg.tabId >= 0 ? msg.tabId : sender.tab?.id;
        if (!Number.isInteger(tabId) || tabId < 0) {
          const active = await api.tabs.query({ active: true, currentWindow: true });
          tabId = active.find(tab => /^https?:/i.test(tab.url || ''))?.id;
        }
        if (!Number.isInteger(tabId) || tabId < 0) throw new Error("No accessible web page is selected");
        await api.tabs.create({ url: api.runtime.getURL(`popup.html?tabId=${tabId}`) });
        reply({ ok: true });
      } catch (e) { reply({ ok: false, error: String(e?.message || e) }); }
    })();
    return true;
  }
  if (msg?.type === "omnigetDoctor") {
    (async () => {
      await discoveryReady;
      const c = await cfg();
      let connected = false, reason = "";
      try { await request("/heartbeat", {}); connected = true; }
      catch (e) { reason = String(e?.message || e); }
      const actual = await cfg();
      let id = Number(msg.tabId ?? sender.tab?.id);
      if (!Number.isInteger(id) || id < 0) {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        id = Number(tabs[0]?.id);
      }
      const tabId = Number.isInteger(id) && id >= 0 ? id : null;
      reply({ ok: true, connected, bridge: actual.bridge, mode: actual.captureMode,
        candidates: tabId === null ? 0 : tabSnapshot(tabId).length,
        undelivered: tabId === null ? 0 : (pending.get(tabId)?.size || 0),
        discoveryEnabled: actual.discoveryEnabled, inlineButtons: actual.inlineButtons,
        reason, advice: connected ? "Desktop connection works." :
          "Start OmniGet. Check that bridge_port matches this extension and that localhost is not blocked. Open the desktop pairing window, then click Re-pair if needed." });
    })();
    return true;
  }
  if (msg?.type === "omnigetGetCandidates") {
    (async () => {
      try {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        const requestedId = Number(msg.tabId);
        const tab = Number.isInteger(requestedId) && requestedId >= 0
          ? await api.tabs.get(requestedId) : tabs[0];
        if (tab?.id == null) throw new Error("No source page. Select an HTTP(S) tab.");
        await discoveryReady;
        const result = await scanTab(tab.id, false);
        reply({ ...result, tab_url: tab.url || "", resources: tabSnapshot(tab.id), pending: pending.get(tab.id)?.size || 0 });
      } catch (e) { reply({ ok: false, error: String(e?.message || e) }); }
    })();
    return true;
  }
  if (msg?.type === "sendCurrent" || msg?.type === "scanCurrent" || msg?.type === "smartAnalyze") {
    (async () => {
      try {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        const requestedId = Number(msg.tabId);
        const tab = Number.isInteger(requestedId) && requestedId >= 0
          ? await api.tabs.get(requestedId) : tabs[0];
        if (!tab?.url || tab?.id == null || !/^https?:/i.test(tab.url)) throw new Error("Open an HTTP(S) page first");
        if (msg.type === "sendCurrent") {
          const result = await request("/capture", {
            url: tab.url, filename: tab.title || "", referrer: "", cookies: await cookiesFor(tab.url),
            user_agent: navigator.userAgent, list_id: null, page_url: tab.url, page_title: tab.title || ""
          });
          reply({ ok: true, result });
        } else {
          const r = await scanTab(tab.id, true);
          if (msg.type === "smartAnalyze") await request("/focus", { page: "browser", page_url: tab.url });
          reply(r);
        }
      } catch (e) { reply({ ok: false, error: String(e.message || e) }); }
    })();
    return true;
  }
});
