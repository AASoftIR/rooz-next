/* OmniGet Media Lens: bounded, incremental DOM + performance discovery and video controls. */
(() => {
  // Safe when tabs were already open and scanTab injects the script on demand.
  if (globalThis.__OMNIGET_MEDIA_LENS_RUNNING__) return;
  globalThis.__OMNIGET_MEDIA_LENS_RUNNING__ = true;
  const api = globalThis.browser ?? chrome;
  const topFrame = window.top === window;
  const known = new Map();
  const unsent = new Map();
  const MAX_RESOURCES = 1000;
  const base = () => ({ page_url: location.href, page_title: document.title, referrer: location.href, user_agent: navigator.userAgent, size: 0 });
  let flushTimer = 0, hoverVideo = null, hoverLink = null, pillHost = null, pillButton = null, radarButton = null, radarCountLabel = null;
  let lastFlush = 0, lastVisibleCount = -1, inlineButtons = true, optionsLoaded = false;
  const videos = new Set();
  const snapshots = new WeakSet();
  let snapshotCount = 0;
  let lastPointerCheck = 0;
  let scanGeneration = 0, scanTimer = 0, rescanTimer = 0;
  let lastPageUrl = location.href;
  let cachedPreview = '', cachedPreviewAt = 0;
  const downloadable = new Set(['manifest', 'video', 'audio', 'file']);
  // Prefer already-advertised images. We never read pixels from a protected
  // player, fetch private media just for a preview, or cache huge data URLs.
  const preview = raw => {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    // JPEG data URLs are produced locally by a canvas, never accepted as SVG/HTML.
    if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]{100,13500}$/.test(raw)) return raw;
    try { const u = new URL(raw.trim(), document.baseURI); return ['http:', 'https:'].includes(u.protocol) && u.href.length <= 2048 ? u.href : ''; }
    catch { return ''; }
  };
  function snapshotVideo(video) {
    if (snapshotCount >= 4 || snapshots.has(video) || video.readyState < 2 || video.videoWidth < 1) return;
    const src = video.currentSrc || video.getAttribute('src') || video.querySelector('source[src]')?.getAttribute('src');
    if (!resolve(src) || video.getAttribute('poster')) return;
    snapshots.add(video); snapshotCount++;
    try {
      const canvas = document.createElement('canvas');
      const width = 176; canvas.width = width; canvas.height = Math.max(50, Math.round(width * video.videoHeight / video.videoWidth));
      if (canvas.height > 120) canvas.height = 120;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const jpg = canvas.toDataURL('image/jpeg', 0.42);
      if (jpg.length <= 14000) add(src, 'video-frame', '', 0, '', 'video', jpg, video.duration);
    } catch { /* Cross-origin/DRM video: do not attempt to read protected pixels. */ }
  }
  function pagePreview() {
    // Performance/resource observers can report hundreds of items in one tick;
    // avoid querying the page DOM for the same preview on every single entry.
    const now = Date.now();
    if (now - cachedPreviewAt < 2500) return cachedPreview;
    cachedPreviewAt = now;
    cachedPreview = preview(document.querySelector('meta[property="og:image"],meta[name="twitter:image"]')?.content || '');
    return cachedPreview;
  }
  function youtubePage() {
    try {
      const u = new URL(location.href);
      const host = u.hostname.toLowerCase();
      const id = host === 'youtu.be' ? u.pathname.split('/')[1] :
        /(^|\.)youtube\.com$/.test(host) ? (u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)/)?.[1]) : null;
      return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? { id, url: location.href, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } : null;
    } catch { return null; }
  }

  function socialPost(raw) {
    try {
      const u = new URL(raw, document.baseURI), host = u.hostname.toLowerCase();
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
      const parts = u.pathname.split('/').filter(Boolean);
      if (['instagram.com','www.instagram.com','m.instagram.com'].includes(host) && parts.length >= 2 && ['p','reel','reels','tv','stories'].includes(parts[0])) return u.href;
      if (['x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com'].includes(host) && parts.length >= 3 && parts[1] === 'status' && /^\d+$/.test(parts[2])) return u.href;
    } catch {}
    return '';
  }

  const resolve = raw => {
    try { const u = new URL(raw, document.baseURI); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; }
    catch { return ''; }
  };
  const filename = url => { try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || 'media'); } catch { return 'media'; } };
  const classify = (url, mime = '') => {
    const ext = ((new URL(url).pathname.toLowerCase().match(/\.([a-z0-9]{1,9})$/) || [])[1] || '');
    const m = mime.toLowerCase();
    if (['m3u8', 'mpd'].includes(ext) || /mpegurl|dash\+xml/.test(m)) return 'manifest';
    if (m.startsWith('video/') || ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'avi'].includes(ext)) return 'video';
    if (m.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav'].includes(ext)) return 'audio';
    if (['pdf', 'zip', '7z', 'rar', 'tar', 'gz', 'xz', 'zst', 'iso', 'apk', 'exe', 'deb', 'rpm', 'appimage', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'torrent'].includes(ext)) return 'file';
    return 'resource';
  };
  function add(raw, source = 'dom', mime = '', size = 0, name = '', hint = '', thumbnail = '', duration = 0) {
    const url = resolve(raw);
    if (!url) return null;
    const detected = classify(url, mime);
    const kind = detected === 'manifest' ? detected : (downloadable.has(hint) ? hint : detected);
    // Do not classify every image, iframe or JavaScript bundle as a download.
    if (!downloadable.has(kind) && source !== 'explicit-download') return null;
    const old = known.get(url);
    const row = { ...base(), url, source, mime, size: Math.max(0, Number(size) || 0), filename: name || filename(url), kind: kind === 'resource' ? 'file' : kind, thumbnail: preview(thumbnail) || (source !== 'social-post-link' && (kind === 'video' || kind === 'manifest') ? pagePreview() : ''), duration: Number.isFinite(Number(duration)) && duration > 0 ? Math.floor(duration) : 0 };
    if (old) {
      row.kind = downloadable.has(old.kind) && !downloadable.has(kind) ? old.kind : row.kind;
      row.mime = mime || old.mime;
      row.size = Math.max(old.size || 0, row.size);
      if (!name && old.filename) row.filename = old.filename;
      if (!row.thumbnail) row.thumbnail = old.thumbnail || '';
      if (!row.duration) row.duration = old.duration || 0;
      if (row.kind === old.kind && row.mime === old.mime && row.size === old.size && row.filename === old.filename && row.thumbnail === old.thumbnail && row.duration === old.duration) return old;
      known.delete(url);
    }
    known.set(url, row);
    unsent.set(url, row);
    while (known.size > MAX_RESOURCES) known.delete(known.keys().next().value);
    while (unsent.size > MAX_RESOURCES) unsent.delete(unsent.keys().next().value);
    updateRadar();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 420);
    return row;
  }
  function tryUrlAttribute(node, attr, source, hint = '') {
    const v = node.getAttribute?.(attr);
    if (v) add(v, source, node.getAttribute('type') || '', 0, node.getAttribute('download') || '', hint);
  }
  function scanNode(node) {
    if (!node || node.nodeType !== 1 || node === pillHost) return;
    if (node.matches?.('video')) {
      videos.add(node);
      const poster = node.getAttribute('poster') || pagePreview();
      if (node.currentSrc) add(node.currentSrc, 'video-current', '', 0, '', 'video', poster, node.duration);
      if (node.getAttribute('src')) add(node.getAttribute('src'), 'video-src', '', 0, '', 'video', poster, node.duration);
      node.querySelectorAll('source[src]').forEach(s => add(s.getAttribute('src'), 'video-source', s.getAttribute('type') || '', 0, '', 'video', poster, node.duration));
    } else if (node.matches?.('audio')) {
      if (node.currentSrc) add(node.currentSrc, 'audio-current', '', 0, '', 'audio');
      tryUrlAttribute(node, 'src', 'audio-src', 'audio');
    } else if (node.matches?.('source[src]')) {
      const p = node.closest('video,audio');
      tryUrlAttribute(node, 'src', 'media-source', p?.tagName === 'AUDIO' ? 'audio' : 'video');
    } else if (node.matches?.('a[href]')) {
      const href = node.getAttribute('href') || '';
      const post = socialPost(href);
      if (post) add(post, 'social-post-link', 'video/social', 0, node.textContent?.trim().slice(0, 120) || 'Social media post', 'video', node.querySelector?.('img')?.currentSrc || node.querySelector?.('img')?.src || '');
      if (href) add(href, node.hasAttribute('download') ? 'explicit-download' : 'dom-link', node.getAttribute('type') || '', 0, node.getAttribute('download') || '');
    }
    if (node.matches?.('[data-src],[data-url],[data-file],[data-download],[data-video-src],[data-hls],[data-manifest]')) {
      for (const attr of ['data-src', 'data-url', 'data-file', 'data-download']) tryUrlAttribute(node, attr, `dom-${attr}`);
      for (const attr of ['data-video-src', 'data-hls', 'data-manifest']) {
        const raw = node.getAttribute(attr);
        if (raw) add(raw, `dom-${attr}`, '', 0, '', attr === 'data-video-src' ? 'video' : 'manifest', node.getAttribute('poster') || '');
      }
    }
    if (node.matches?.('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:audio"],meta[name="twitter:player:stream"]')) {
      add(node.content, 'meta-media', '', 0, '', node.getAttribute('property') === 'og:audio' ? 'audio' : 'video', pagePreview());
    }
    if (node.matches?.('script[type="application/ld+json"]')) {
      try { scanStructured(JSON.parse(node.textContent || '')); } catch { /* malformed page metadata */ }
    }
  }
  function scanStructured(value, depth = 0, relevant = false) {
    if (depth > 5 || value == null) return;
    if (typeof value === 'string') { if (relevant) add(value, 'structured-data'); return; }
    if (Array.isArray(value)) { value.slice(0, 80).forEach(v => scanStructured(v, depth + 1, relevant)); return; }
    if (typeof value !== 'object') return;
    // Schema.org VideoObject exposes posters even when the player URL has no
    // file extension (for example /asset?id=123). Keep the media URL as the
    // download target; never accidentally replace it with the thumbnail URL.
    const types = [value['@type']].flat().filter(v => typeof v === 'string');
    const isVideo = types.some(t => /(^|:)VideoObject$/i.test(t));
    const isAudio = types.some(t => /(^|:)AudioObject$/i.test(t));
    if (isVideo || isAudio) {
      const raw = value.contentUrl || value.downloadUrl;
      const thumbnail = Array.isArray(value.thumbnailUrl) ? value.thumbnailUrl[0] : value.thumbnailUrl;
      const duration = typeof value.duration === 'string' ? value.duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i) : null;
      const seconds = duration ? Number(duration[1] || 0) * 3600 + Number(duration[2] || 0) * 60 + Number(duration[3] || 0) : 0;
      if (typeof raw === 'string') add(raw, 'structured-video', '', 0, typeof value.name === 'string' ? value.name.slice(0, 220) : '', isVideo ? 'video' : 'audio', thumbnail, seconds);
    }
    for (const [key, val] of Object.entries(value).slice(0, 120)) {
      const mediaField = /^(contenturl|downloadurl|embedurl|audio|video|fileurl)$/i.test(key);
      if (mediaField || depth < 2) scanStructured(val, depth + 1, mediaField);
    }
  }
  function scan() {
    // Always handle players and page metadata first. On huge sites there may be
    // 3,000 unrelated anchors before the first video. Process extra links in
    // short background batches so scanning never blocks page interaction.
    const generation = ++scanGeneration;
    clearTimeout(scanTimer);
    scanNode(document.documentElement);
    const priority = document.querySelectorAll('video,audio,source[src],meta[property^="og:"],meta[name="twitter:player:stream"],script[type="application/ld+json"]');
    for (let i = 0; i < Math.min(priority.length, 1600); i++) scanNode(priority[i]);
    const nodes = document.querySelectorAll('a[href],[data-src],[data-url],[data-file],[data-download],[data-video-src],[data-hls],[data-manifest]');
    let position = 0;
    // First paint must not pause while thousands of unrelated links are read.
    for (; position < Math.min(nodes.length, 360); position++) scanNode(nodes[position]);
    if (position < nodes.length) {
      const max = Math.min(nodes.length, 15000);
      const continueScan = () => {
        if (generation !== scanGeneration) return;
        const end = Math.min(max, position + 160);
        for (; position < end; position++) scanNode(nodes[position]);
        if (position < max) scanTimer = setTimeout(continueScan, 30);
      };
      scanTimer = setTimeout(continueScan, 30);
    }
    // A YouTube watch/short page is a yt-dlp target; avoid mistaking DASH segments for full files.
    const yt = youtubePage();
    if (yt) add(yt.url, 'youtube-page', 'video/youtube', 0, document.title || `YouTube ${yt.id}`, 'video', yt.thumb);
    const social = socialPost(location.href);
    if (social) add(social, 'social-post', 'video/social', 0, document.title || 'Social media post', 'video', pagePreview());
    for (const entry of performance.getEntriesByType('resource').slice(-400)) add(entry.name, 'performance', '', entry.encodedBodySize || 0);
    return [...known.values()].slice(-MAX_RESOURCES);
  }
  async function flush() {
    if (!unsent.size) return;
    const entries = [...unsent.values()].slice(0, 200);
    entries.forEach(item => unsent.delete(item.url));
    try {
      const result = await api.runtime.sendMessage({ type: 'omnigetResources', resources: entries });
      if (result?.ok === false) throw new Error(result.error || 'Resource relay unavailable');
      lastFlush = Date.now();
    } catch {
      // Reloads/extensions restarting must not permanently discard discovered URLs.
      for (const item of entries) if (!unsent.has(item.url)) unsent.set(item.url, item);
      return;
    }
    if (unsent.size) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 900); }
  }
  function ensurePill() {
    if (pillHost || !inlineButtons || !document.documentElement) return;
    pillHost = document.createElement('div');
    pillHost.id = 'omniget-media-lens-host';
    Object.assign(pillHost.style, { position: 'fixed', inset: '0', zIndex: '2147483646', pointerEvents: 'none' });
    const root = pillHost.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `button{font:650 12px/1.2 system-ui,-apple-system,sans-serif;letter-spacing:.01em;color:#edfff8;border:1px solid rgba(109,241,193,.37);background:#122420f5;box-shadow:0 10px 34px rgba(0,0,0,.4),inset 0 1px rgba(255,255,255,.10);cursor:pointer;pointer-events:auto;transition:background .16s ease,border-color .16s ease,transform .16s ease}button:focus-visible{outline:2px solid #8af5ca;outline-offset:3px}button:hover{background:#235044;border-color:#8af5ca;transform:translateY(-1px)}button:active{transform:translateY(0)}#video{position:absolute;display:none;border-radius:12px;padding:10px 13px}#radar{position:absolute;bottom:20px;right:20px;border-radius:999px;padding:11px 15px;background:linear-gradient(140deg,#10221e,#193c32)}small{font-size:10px;color:#a4f7d6;font-variant-numeric:tabular-nums}@media(prefers-reduced-motion:reduce){button{transition:none!important;transform:none!important}}`;
    pillButton = document.createElement('button');
    pillButton.id = 'video'; pillButton.textContent = '⇩ Download video'; pillButton.title = 'Download the media source through OmniGet';
    pillButton.addEventListener('click', async e => {
      if (!e.isTrusted) return;
      e.stopPropagation();
      const video = hoverVideo;
      const link = hoverLink;
      if (!video && !link) return;
      const direct = video ? findVideoSource(video) : resolve(link?.href);
      if (direct) {
        const classified = classify(direct);
        const targetKind = video || socialPost(direct) ? 'video' : classified;
        add(direct, video ? 'video-control' : 'link-control', '', 0, '', targetKind);
        try {
          const r = await api.runtime.sendMessage({ type: 'omnigetCaptureMedia', resource: { ...base(), url: direct, filename: filename(direct), kind: targetKind, source: video ? 'inline-video' : 'inline-link' } });
          if (!r?.ok) throw new Error(r?.error || 'Desktop is offline');
          pillButton.textContent = '✓ Sent to OmniGet';
        } catch {
          pillButton.textContent = 'Desktop offline — open Media Lens';
          try { await api.runtime.sendMessage({ type: 'omnigetOpenMediaLens' }); } catch {}
        }
      } else {
        scan(); void flush();
        try { await api.runtime.sendMessage({ type: 'omnigetOpenMediaLens' }); } catch { /* Browser may block tab opening */ }
        pillButton.textContent = 'See streams in Media Lens';
      }
      setTimeout(updateVideoPill, 2500);
    });
    root.append(style, pillButton);
    // Only the top frame gets the radar badge. Embedded players have their own
    // video controls inside the iframe viewport.
    if (topFrame) {
      radarButton = document.createElement('button');
      radarButton.id = 'radar'; radarButton.title = 'Open the Media Lens for this page';
      const radarName = document.createTextNode('◎ Media Lens\u00a0');
      radarCountLabel = document.createElement('small');
      radarButton.append(radarName, radarCountLabel);
      radarButton.addEventListener('click', async e => {
        if (!e.isTrusted) return;
        scan(); void flush();
        try { await api.runtime.sendMessage({ type: 'omnigetOpenMediaLens' }); } catch {}
      });
      root.append(radarButton);
    }
    document.documentElement.appendChild(pillHost);
    updateRadar();
  }
  function findVideoSource(video) {
    const all = [video.currentSrc, video.src, ...[...video.querySelectorAll('source[src]')].map(s => s.src)];
    return all.map(resolve).find(Boolean) || '';
  }
  function updateVideoPill() {
    const target = hoverVideo || hoverLink;
    if (!pillButton || !target || !target.isConnected) { if (pillButton) pillButton.style.display = 'none'; return; }
    const rect = target.getBoundingClientRect();
    if ((hoverVideo && (rect.width < 160 || rect.height < 90)) || rect.bottom < 0 || rect.top > innerHeight) { pillButton.style.display = 'none'; return; }
    const source = hoverVideo ? findVideoSource(hoverVideo) : resolve(hoverLink?.href);
    pillButton.textContent = hoverVideo ? (source ? '⇩ Download video' : '⌕ Find video sources') : socialPost(source) ? '⇩ Download social post' : '⇩ Download file';
    pillButton.style.display = 'block';
    pillButton.style.top = `${Math.max(8, Math.min(innerHeight - 42, rect.top + (hoverVideo ? 12 : -4)))}px`;
    pillButton.style.left = `${Math.max(8, Math.min(innerWidth - 185, rect.right - (hoverVideo ? 170 : 0)))}px`;
  }
  function updateRadar() {
    // All entries in known are downloadable; tracking count is O(1), not O(n)
    // per individual resource event on high-traffic pages.
    const count = known.size;
    const countText = `${count} found`;
    if (lastVisibleCount === count && radarCountLabel?.textContent === countText) return;
    lastVisibleCount = count;
    if (radarCountLabel) radarCountLabel.textContent = countText;
  }
  function scheduleRescan() {
    if (rescanTimer) return;
    rescanTimer = setTimeout(() => { rescanTimer = 0; scan(); void flush(); }, 650);
  }
  // The mutation observer handles changed nodes, not a full-document scan each time.
  const observer = new MutationObserver(mutations => {
    let budget = 180;
    for (const m of mutations) {
      if (--budget <= 0) { scheduleRescan(); break; }
      if (m.target === pillHost || pillHost?.contains(m.target)) continue;
      if (m.type === 'attributes') scanNode(m.target);
      else for (const node of m.addedNodes) {
        if (node === pillHost || node.nodeType !== 1) continue;
        scanNode(node);
        const children = node.querySelectorAll?.('video,audio,source[src],a[href],[data-src],[data-url],[data-file],[data-download],[data-video-src],[data-hls],[data-manifest]');
        for (let i=0; i<Math.min(children?.length || 0, 160); i++) scanNode(children[i]);
        if ((children?.length || 0) > 160) scheduleRescan();
      }
    }
  });
  if (document.documentElement) observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['href', 'src', 'data-src', 'data-url', 'data-file', 'data-download', 'data-video-src', 'data-hls', 'data-manifest', 'poster'] });
  function videoAt(x, y) {
    for (const video of videos) {
      if (!video.isConnected) { videos.delete(video); continue; }
      const r = video.getBoundingClientRect();
      if (r.width >= 160 && r.height >= 90 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return video;
    }
    return null;
  }
  document.addEventListener('pointermove', e => {
    if (Date.now() - lastPointerCheck < 95 || pillHost === e.target) return;
    lastPointerCheck = Date.now();
    const direct = e.target?.closest?.('video');
    // Works on players with a button/canvas layer above the HTML5 video.
    const video = direct || videoAt(e.clientX, e.clientY);
    if (video) { hoverVideo = video; hoverLink = null; updateVideoPill(); return; }
    const link = e.target?.closest?.('a[href]');
    const href = link ? resolve(link.href) : '';
    hoverLink = link && (downloadable.has(classify(href)) || Boolean(socialPost(href)) || link.hasAttribute('download')) ? link : null;
    hoverVideo = null;
    updateVideoPill();
  }, { capture: true, passive: true });
  document.addEventListener('play', e => { if (e.target?.tagName === 'VIDEO') { hoverVideo = e.target; scanNode(e.target); snapshotVideo(e.target); updateVideoPill(); } }, true);
  document.addEventListener('loadedmetadata', e => { if (e.target?.tagName === 'VIDEO') scanNode(e.target); }, true);
  document.addEventListener('loadeddata', e => { if (e.target?.tagName === 'VIDEO') snapshotVideo(e.target); }, true);
  window.addEventListener('scroll', updateVideoPill, { passive: true, capture: true });
  window.addEventListener('resize', updateVideoPill, { passive: true });
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) add(e.name, 'performance', '', e.encodedBodySize || 0); }).observe({ type: 'resource', buffered: true }); } catch {}
  api.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'omnigetScan' || msg?.type === 'omnigetGetMedia') {
      const resources = scan();
      void flush();
      reply({ ok: true, resources, detected: resources.length, lastFlush });
      return false;
    }
    if (msg?.type === 'omnigetSelection') {
      const text = String(msg.selectionText || '');
      const urls = (text.match(/https?:\/\/[^\s<>"']+/g) || []).map(u => add(u, 'selection'));
      reply({ ok: true, resources: urls.filter(Boolean) });
      return false;
    }
  });
  function applyButtons(enabled) {
    inlineButtons = enabled !== false;
    optionsLoaded = true;
    if (inlineButtons) ensurePill();
    else if (pillHost) {
      pillHost.remove(); pillHost = pillButton = radarButton = radarCountLabel = null;
    }
  }
  api.storage?.local?.get({ inlineButtons: true })
    .then(c => applyButtons(c.inlineButtons))
    .catch(() => applyButtons(true));
  api.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.inlineButtons) applyButtons(changes.inlineButtons.newValue);
  });
  setTimeout(() => { if (optionsLoaded && inlineButtons) ensurePill(); scan(); void flush(); }, 450);
  // Metadata is often populated after DOMContentLoaded; one delayed pass catches
  // SPA players without permanent timers or polling on every animation frame.
  setTimeout(() => { scan(); void flush(); }, 2400);
  // Lightweight SPA navigation detection (YouTube/React players can replace the
  // video without a traditional navigation). Only scan when URL changes.
  setInterval(() => {
    if (location.href === lastPageUrl) return;
    lastPageUrl = location.href;
    known.clear(); unsent.clear(); videos.clear(); snapshotCount = 0;cachedPreviewAt=0;cachedPreview='';
    scan(); void flush(); updateRadar();
  }, 1800);
})();
