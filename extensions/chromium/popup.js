/* DOM-only rendering: filenames and URLs from arbitrary pages never become HTML. */
const api = globalThis.browser ?? chrome;
const $ = id => document.getElementById(id);
const isBrowserPromise = typeof globalThis.browser !== 'undefined';
const send = msg => isBrowserPromise ? api.runtime.sendMessage(msg) : new Promise((resolve, reject) => {
  api.runtime.sendMessage(msg, response => {
    const err = api.runtime.lastError;
    if (err) reject(new Error(err.message)); else resolve(response);
  });
});
const sourceTabId = (() => {
  const id = Number(new URLSearchParams(location.search).get('tabId'));
  return Number.isInteger(id) && id > 0 ? id : undefined;
})();
const withTab = msg => sourceTabId === undefined ? msg : { ...msg, tabId: sourceTabId };
const state = { candidates: [], selected: new Set(), filter: 'all', host: 'all', previewOnly: false, search: '', sort: 'signal', diagnosis: null, revision: -1 };
if (sourceTabId !== undefined) document.body.classList.add('standalone-lens');
const trunc = (s, n = 70) => String(s || '').length > n ? String(s).slice(0, n - 1) + '…' : String(s || '');
function setMessage(message, error = false) { $('message').textContent = message; $('message').classList.toggle('error', error); }
function hostname(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } }
function requiresMediaExtractor(row) {
  if (row.kind === 'manifest') return true;
  const host = hostname(row.url);
  return ['youtube.com','www.youtube.com','m.youtube.com','youtu.be',
    'instagram.com','www.instagram.com','m.instagram.com',
    'x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com'].includes(host)
    && /\.(?:mp4|webm|m4a|mp3)(?:[?#]|$)/i.test(row.url);
}
function discoverySignal(r) {
  if (r.source === 'youtube-page') return 'YouTube page · use desktop extractor';
  if (r.source === 'social-post' || r.source === 'social-post-link') return 'Social post · desktop extractor';
  if (/video-current|video-src|video-source|video-frame|video-control/.test(r.source || '')) return 'HTML5 player';
  if (/network|webrequest|performance/.test(r.source || '')) return 'Network detected';
  if (/structured|meta/.test(r.source || '')) return 'Page metadata';
  return r.source === 'explicit-download' ? 'Download link' : 'Page link';
}
function refreshHosts() {
  const select = $('hostFilter');
  const hosts = [...new Set(state.candidates.map(r => hostname(r.url)).filter(Boolean))].sort();
  if (state.host !== 'all' && !hosts.includes(state.host)) state.host = 'all';
  select.replaceChildren();
  const all = document.createElement('option'); all.value = 'all'; all.textContent = 'All websites'; select.append(all);
  for (const host of hosts) { const option = document.createElement('option'); option.value = host; option.textContent = host; select.append(option); }
  select.value = state.host;
}
function filtered() {
  const candidates = state.candidates.filter(r => (state.filter === 'all' || r.kind === state.filter) &&
    (state.host === 'all' || hostname(r.url) === state.host) &&
    (!state.previewOnly || Boolean(r.thumbnail)) &&
    (!state.search || `${r.filename} ${r.url} ${r.mime} ${r.page_title}`.toLowerCase().includes(state.search)));
  const priority = { video: 6, manifest: 5, audio: 3, file: 2 };
  if (state.sort === 'size') candidates.sort((a, b) => (b.size || 0) - (a.size || 0));
  else if (state.sort === 'name') candidates.sort((a, b) => String(a.filename || '').localeCompare(String(b.filename || '')));
  else if (state.sort === 'source') candidates.sort((a, b) => hostname(a.url).localeCompare(hostname(b.url)) || String(a.filename || '').localeCompare(String(b.filename || '')));
  else candidates.sort((a, b) => (priority[b.kind] || 0) - (priority[a.kind] || 0) || (b.size || 0) - (a.size || 0));
  return candidates;
}
async function capture(resource, button) {
  if (button) { button.disabled = true; button.textContent = 'Sending…'; }
  try {
    const result = await send({ type: 'omnigetCaptureMedia', resource });
    if (!result?.ok) throw new Error(result?.error || 'OmniGet is offline');
    if (button) button.textContent = '✓ Queued';
    setMessage(`Queued ${trunc(resource.filename || resource.url, 45)} in OmniGet.`);
    return true;
  } catch (e) {
    if (button) { button.disabled = false; button.textContent = '⇩ Download'; }
    setMessage(`Cannot send: ${e?.message || e}. Start OmniGet and retry.`, true);
    return false;
  }
}
function updateSelection() {
  $('chosen').textContent = `${state.selected.size} selected`;
  $('batch').disabled = state.selected.size === 0;
  $('copySelected').disabled = state.selected.size === 0;
  $('copyPlaylist').disabled = !state.candidates.some(r => state.selected.has(r.url) && ['video','audio','manifest'].includes(r.kind));
  const visible = filtered();
  $('selectAll').checked = !!visible.length && visible.every(r => state.selected.has(r.url));
}
function render() {
  const scrollTop = $('results').scrollTop;
  $('results').replaceChildren();
  const rows = filtered();
  $('countAll').textContent = String(state.candidates.length);
  $('countVideo').textContent = String(state.candidates.filter(r => r.kind === 'video').length);
  $('countStream').textContent = String(state.candidates.filter(r => r.kind === 'manifest').length);
  $('countFile').textContent = String(state.candidates.filter(r => r.kind === 'file').length);
  if (!rows.length) {
    const empty = document.createElement('div'); empty.className = 'lens-empty';
    empty.textContent = state.candidates.length ? 'No matches in this filter.' : 'No accessible direct media found yet. Play the video and scan again; or try Deep scan for dynamic sites.';
    $('results').appendChild(empty);
  }
  for (const r of rows.slice(0, 160)) {
    const item = document.createElement('article'); item.className = 'lens-item';
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = state.selected.has(r.url); check.title = 'Select';
    check.addEventListener('change', () => { if (check.checked) state.selected.add(r.url); else state.selected.delete(r.url); updateSelection(); });
    const icon = document.createElement('span'); icon.className = `lens-kind kind-${r.kind}`;
    icon.textContent = ({ video: '▶', manifest: '≋', audio: '♫', file: '▤' })[r.kind] || '⇩';
    // Previews are only accepted as bounded HTTP(S) URLs. DOM text is never HTML.
    if (r.thumbnail && (r.kind === 'video' || r.kind === 'manifest')) {
      try {
        const u = new URL(r.thumbnail);
        if ((['https:', 'http:'].includes(u.protocol) && r.thumbnail.length <= 2048) || /^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,13500}$/.test(r.thumbnail)) {
          const picture = document.createElement('img');
          picture.className = 'lens-thumb'; picture.alt = 'Video thumbnail';
          picture.loading = 'lazy'; picture.decoding = 'async'; picture.referrerPolicy = 'no-referrer';
          picture.addEventListener('error', () => { icon.textContent = ({ video: '▶', manifest: '≋' })[r.kind] || '⇩'; }, { once: true });
          picture.src = u.href; icon.replaceChildren(picture);
        }
      } catch { /* Invalid preview URL; retain type icon */ }
    }
    const info = document.createElement('div'); info.className = 'lens-item-info';
    const title = document.createElement('b'); title.textContent = trunc(r.filename || r.url, 55); title.title = r.filename || r.url;
    const url = document.createElement('small');
    try { url.textContent = `${new URL(r.url).hostname} · ${r.kind}${r.duration ? ` · ${Math.floor(r.duration / 60)}:${String(Math.floor(r.duration % 60)).padStart(2, '0')}` : ''}${r.size > 0 ? ` · ${(r.size / 1048576).toFixed(1)} MiB` : ''}`; } catch { url.textContent = r.kind; }
    url.title = r.url;
    const buttons = document.createElement('div'); buttons.className = 'lens-item-actions';
    const copy = document.createElement('button'); copy.textContent = '⧉'; copy.title = 'Copy direct URL'; copy.addEventListener('click', async () => { await navigator.clipboard.writeText(r.url); copy.textContent = '✓'; });
    const download = document.createElement('button'); download.textContent = '⇩ OmniGet'; download.className = 'item-download'; download.title = 'Queue in OmniGet desktop'; download.addEventListener('click', () => void capture(r, download));
    const native = document.createElement('button'); native.textContent = '↧'; native.title = 'Save directly with the browser (works without desktop)';
    native.disabled = requiresMediaExtractor(r);
    native.addEventListener('click', async () => {
      native.disabled = true;
      try {
        const result = await send({ type: 'omnigetBrowserDownload', resource: r });
        if (!result?.ok) throw new Error(result?.error || 'Browser download failed');
        setMessage('Browser save dialog opened for ' + trunc(r.filename || r.url, 45));
      } catch (e) { setMessage(String(e.message || e), true); }
      finally { native.disabled = requiresMediaExtractor(r); }
    });
    const signal = document.createElement('small'); signal.className = 'lens-origin'; signal.textContent = discoverySignal(r);
    info.append(title, url, signal); buttons.append(copy, download, native); item.append(check, icon, info, buttons); $('results').append(item);
  }
  updateSelection();
  $('results').scrollTop = scrollTop;
}
async function scan() {
  $('scan').disabled = true; $('scan').textContent = '⌕ Scanning…';
  try {
    const r = await send(withTab({ type: 'omnigetGetCandidates' }));
    if (!r?.ok) throw new Error(r?.error || 'Cannot scan this page');
    const unique = new Map();
    for (const row of r.resources || []) if (row?.url && /^https?:/i.test(row.url)) unique.set(row.url, row);
    state.candidates = [...unique.values()];
    state.selected = new Set([...state.selected].filter(url => unique.has(url)));
    refreshHosts();
    render();
    $('liveState').textContent = `Live · ${state.candidates.length} found`;
    setMessage(`${state.candidates.length} candidate(s) detected${r.respondingFrames ? ` · ${r.respondingFrames} frame(s) scanned` : ' · network-only scan'}.${r.pending ? ` ${r.pending} waiting for desktop.` : ''}${r.hint ? ` ${r.hint}` : ''}`);
  } catch (e) { setMessage(`Scan failed: ${e?.message || e}. Reload the page and retry.`, true); }
  finally { $('scan').disabled = false; $('scan').textContent = '◎ Scan this page'; }
}
async function init() {
  try {
    const c = await api.storage.local.get({ captureMode: 'ask' });
    $('mode').textContent = ({ ask: 'Ask before browser download takeover', auto: 'Automatic browser download takeover', off: 'Manual capture only' })[c.captureMode] || c.captureMode;
    const r = await send({ type: 'ping' });
    $('dot').classList.toggle('on', !!r?.ok);
    $('connection').textContent = r?.ok ? 'Desktop connected' : 'Desktop offline · discovery still works';
  } catch { $('connection').textContent = 'Desktop offline · discovery still works'; }
  await scan();
  // While the Lens is open, show newly detected network media without repeatedly
  // rescanning the entire document or contacting the desktop bridge.
  setInterval(async () => {
    if (document.visibilityState === 'hidden') return;
    try {
      const r = await send(withTab({ type: 'omnigetGetCachedCandidates' }));
      if (!r?.ok || r.revision === state.revision) return;
      state.revision = r.revision;
      const merged = new Map(state.candidates.map(x => [x.url, x]));
      for (const item of r.resources || []) if (item?.url) merged.set(item.url, { ...merged.get(item.url), ...item });
      state.candidates = [...merged.values()];
      refreshHosts();
      render();
      $('liveState').textContent = `Live · ${state.candidates.length} found`;
    } catch { /* lens continues to work offline */ }
  }, 2200);
}
$('scan').onclick = () => void scan();
$('openLens').onclick = async () => {
  const result = await send(withTab({ type: 'omnigetOpenMediaLens' }));
  if (!result?.ok) setMessage(result?.error || 'Cannot open the full workspace.', true);
};
$('smart').onclick = async () => {
  setMessage('Opening Desktop Smart Page Grabber (requires OmniGet running).');
  const r = await send(withTab({ type: 'smartAnalyze' }));
  if (!r?.ok) setMessage(r?.error || 'Start OmniGet to use the Desktop Grabber.', true);
};
$('send').onclick = async () => { const r = await send(withTab({ type: 'sendCurrent' })); setMessage(r?.ok ? 'Page URL queued.' : (r?.error || 'Cannot send page URL.'), !r?.ok); };
$('options').onclick = () => api.runtime.openOptionsPage();
$('refresh').onclick = () => void scan();
$('sort').onchange = e => { state.sort = e.target.value; render(); };
$('hostFilter').onchange = e => { state.host = e.target.value; render(); };
$('previewOnly').onchange = e => { state.previewOnly = e.target.checked; render(); };
$('selectMedia').onclick = () => {
  const rows = filtered().filter(r => ['video','audio','manifest'].includes(r.kind)).slice(0, 20);
  for (const row of rows) state.selected.add(row.url);
  render();setMessage(rows.length ? `Selected ${rows.length} media candidate(s). Batch sending is limited to 20 per action.` : 'No media candidates in this view.');
};
async function runDoctor() {
  $('doctorDetail').textContent = 'Checking local bridge…';
  try {
    const result = await send(withTab({ type: 'omnigetDoctor' }));
    state.diagnosis = result;
    if (!result?.ok) throw new Error(result?.error || 'Diagnostics unavailable');
    $('doctorDetail').textContent = [
      `Desktop: ${result.connected ? 'connected ✓' : 'offline ✕'}`,
      `Bridge: ${result.bridge}`,
      `Capture mode: ${result.mode}`,
      `Discovery: ${result.discoveryEnabled ? 'enabled' : 'disabled'}`,
      `Inline controls: ${result.inlineButtons ? 'enabled' : 'disabled'}`,
      `Local candidates: ${result.candidates} · Undelivered: ${result.undelivered}`,
      result.reason ? `Error: ${result.reason}` : result.advice
    ].join('\n');
  } catch (e) { $('doctorDetail').textContent = String(e.message || e); }
}
$('doctor').onclick = () => { $('doctorPanel').hidden = false; void runDoctor(); };
$('doctorClose').onclick = () => { $('doctorPanel').hidden = true; };
$('repair').onclick = async () => {
  $('doctorDetail').textContent = 'Searching local ports and refreshing pairing…';
  const r = await send({ type: 'pair' });
  if (!r?.ok) setMessage(`Re-pair failed: ${r?.error || 'Desktop unavailable'}`, true);
  await runDoctor();
};
$('copyDiagnostics').onclick = async () => {
  const result = state.diagnosis || {};
  const safe = { version: api.runtime.getManifest().version,
    connected: result.connected, bridge: result.bridge, mode: result.mode,
    discoveryEnabled: result.discoveryEnabled, inlineButtons: result.inlineButtons,
    candidates: result.candidates, undelivered: result.undelivered,
    status: result.connected ? 'connected' : 'bridge unreachable' }; // Never copy arbitrary errors, tokens/cookies or browsing URLs.
  try { await navigator.clipboard.writeText(JSON.stringify(safe, null, 2)); setMessage('Diagnostics copied; no tokens or cookies included.'); }
  catch (e) { setMessage(String(e.message || e), true); }
};
$('search').oninput = e => { state.search = e.target.value.trim().toLowerCase(); render(); };
$('filters').addEventListener('click', e => { const target = e.target.closest('[data-filter]'); if (!target) return; state.filter = target.dataset.filter; $('filters').querySelectorAll('button').forEach(b => b.classList.toggle('selected', b === target)); render(); });
$('selectAll').onchange = e => { for (const r of filtered()) { if (e.target.checked) state.selected.add(r.url); else state.selected.delete(r.url); } render(); };
$('copySelected').onclick = async () => {
  const urls = filtered().filter(r => state.selected.has(r.url)).slice(0, 100).map(r => r.url);
  if (!urls.length) return;
  try {
    await navigator.clipboard.writeText(urls.join('\n'));
    setMessage(`Copied ${urls.length} selected link(s) to clipboard.`);
  } catch (e) { setMessage(`Copy failed: ${e?.message || e}`, true); }
};
$('copyPlaylist').onclick = async () => {
  const media = state.candidates.filter(r => state.selected.has(r.url) && ['video','audio','manifest'].includes(r.kind)).slice(0,100);
  if (!media.length) return;
  const title = s => String(s || '').replace(/[\r\n\u0000-\u001f]/g,' ').slice(0,180);
  const playlist = '#EXTM3U\n' + media.map(r => `#EXTINF:${r.duration > 0 ? Math.floor(r.duration) : -1},${title(r.filename || r.page_title || 'Media')}\n${r.url}`).join('\n') + '\n';
  try { await navigator.clipboard.writeText(playlist); setMessage(`Copied a ${media.length}-item M3U playlist. Stream manifests may require a compatible player.`); }
  catch (e) { setMessage(`Playlist copy failed: ${e?.message || e}`,true); }
};
document.addEventListener('keydown', event => {
  if (event.key === '/' && !/^(input|textarea)$/i.test(document.activeElement?.tagName || '')) {
    event.preventDefault(); $('search').focus();
  }
  if (event.key === 'Escape') {
    if (!$('doctorPanel').hidden) $('doctorPanel').hidden = true;
    else if ($('search').value) { $('search').value = ''; state.search = ''; render(); }
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && state.selected.size && !$('batch').disabled) {
    event.preventDefault(); $('batch').click();
  }
});
$('batch').onclick = async () => {
  const rows = state.candidates.filter(r => state.selected.has(r.url)).slice(0, 20);
  if (!rows.length) return;
  $('batch').disabled = true;
  let done = 0;
  for (const r of rows) if (await capture(r, null)) done++;
  setMessage(`Sent ${done}/${rows.length} selected downloads. Batch limited to 20 for safety.`, done !== rows.length);
  $('batch').disabled = false;
};
void init();
