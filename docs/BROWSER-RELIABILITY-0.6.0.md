# OmniGet 0.6.0 — Browser Reliability Rebuild

**Release type:** source-code reliability release. **Validation class:** local regression and browser DOM tests; not a production-certified binary.

## What failed in 0.5.2 and how 0.6.0 addresses it

| Failure mode | Root cause | Fix | Evidence |
|---|---|---|---|
| The extension reports no media after a while | Chromium MV3 background workers may stop, losing JavaScript Maps and scheduled retries | Non-secret, size-limited discovery snapshot in extension session storage with unsent-delivery restoration | `node tests/browser-lifecycle.test.mjs`: 130 recovered candidates; two batches 120+10 |
| Media Lens hangs when desktop is offline | A scan awaited attempts to pair with many loopback ports and deliver resources | Return local results immediately; queue background delivery with retry | Lifecycle tests and popup DOM tests |
| Download bubble absent over overlay players | A hover implementation checked only the direct `<video>` pointer target | Geometry-based pointer tracking detects video elements behind player controls; works inside frames | `python scripts/test-content-dom.py` |
| Old tabs cannot be scanned | Content script was never injected into tabs opened before installation/upgrade | Inject on-demand into a nonresponding frame using `scripting.executeScript`, then retry | Lifecycle tests |
| Desktop bridge dies silently when port is occupied | The Rust bridge bound only to one requested TCP port | Try the configured port and loopback 17991–18000; save the actual port; expose listening status | Source audit; native Rust execution still required |
| Browser + desktop lose synchrony after a restart | Stored pair/token pointed at a dead port | Re-pair on connection failure and 401/403; connection doctor; 30 s heartbeat | Lifecycle tests |
| Discovery sends login cookies into a database | Browsing credentials collected for every passive media request | Separate discovery from explicit capture; omit cookies from discovery; purge legacy cookies on DB migration and refuse saving them in upsert | Static checks and lifecycle tests |
| Heavy media pages cause UI redraw spikes | Whole desktop Media Radar redrawn on each discovered resource | Throttle updates and redraw only the resource table / counters, preserving active search and selection | Source-level check; desktop visual performance still to be measured |
| Offline user has no download path | Every action required an active OmniGet bridge | Media Lens displays cached results independently; ordinary file/video/audio can be sent to native browser Save dialog | Popup DOM + lifecycle tests |
| UI is difficult to troubleshoot | No clear end-to-end status | Connection Doctor, heartbeat, re-pair, discovered/undelivered counts, safe diagnostics copy | Popup DOM test |
| Firefox rejects HTML templating | `innerHTML` rendered dynamic content in content script | DOM-only text/element insertion; keep Firefox `web-ext lint --warnings-as-errors` | Static check; full web-ext lint requires npm install in CI |

## New functionality

- **Full-tab Media Lens workspace:** the overlay's radar badge opens a larger extension page pinned to the **original source tab**, not the active extension tab. Includes filters, search, size/priority sorting, multi-select and queueing.
- **Two download routes:** `⇩ OmniGet` queues a media/file URL in the desktop app; `↧` uses the browser's native downloader without requiring desktop availability. HLS/DASH manifests are intentionally not falsely represented as completed videos through the browser fallback.
- **Network MIME discovery:** passively observes request paths, response `Content-Type`, `Content-Disposition` and length, including URLs without extensions. Filters out routine fragments, thumbnails and other noise.
- **HTML5 video overlay targeting:** resilient to simple transparent overlay controls and iframe-contained players.
- **Reconnection state machine:** bounded multi-port pairing attempts, delayed replay of pending candidates, automatic credential refresh for an expired/restarted bridge.
- **Desktop connection health:** bridge listening status is visible in Web / IDM, and its port is persisted on successful fallback bind.
- **Security-conscious diagnostics:** a copy operation never exports a bearer token, cookies, page URL or arbitrary raw errors.
- **Self-contained browser integration lab:** synthetic MP4, MP3, ZIP and HLS resources, iframe/overlay player, extensionless responses, download attachment headers. Local-only server under `tests/browser-lab`.

## Validation executed in this development environment

| Command | Result |
|---|---|
| `node tests/browser-bridge.test.mjs` | PASS — 14 assertions |
| `node tests/browser-lifecycle.test.mjs` | PASS — Chromium and Firefox; restore/re-pair/batch/native fallback |
| `python scripts/test-content-dom.py` | PASS — actual Chromium DOM for both variants; overlay/iframe-related behavior simulated |
| `python scripts/test-popup-dom.py` | PASS — real Chromium popup DOM for both variants, offline list/filter/download + XSS-safe filenames + diagnostics |
| `python tests/test-browser-lab.py` | PASS — 7 HTTP fixture routes and media content types |
| `python scripts/check-project.py` | PASS — static invariants, version agreement, privacy migration |
| `python scripts/smoke-web-lab.py` | PASS — 6 sample resources |
| `python tests/test-arch-bootstrap.py` | PASS — immediate success, mirror recovery, controlled failure |
| `node --check extensions/{chromium,firefox}/*.js` | PASS |
| YAML parse and run-block shell syntax checks | PASS during release packaging |

**Not validated here:** compiling full Rust/Tauri, installing the actual MV3 extension into an unrestricted browser and pairing end-to-end with a running Tauri binary, release Firefox `web-ext lint`, npm/Tauri builds. This environment has no Cargo/Rust toolchain or usable npm package registry, and browser navigation to local HTTP test pages is blocked by the environment administrator. CI must perform the remaining stages; no release guarantee is implied.

## Reproduce the integration on your machine

1. Extract the full source ZIP. If upgrading a previous version, **replace the entire extension folder** rather than merging old files.
2. Start OmniGet. Open **Web / IDM → Extension / pairing** to check *Bridge listening* (the port may move within 17991–18000).
3. In Chrome/Chromium/Brave: `chrome://extensions` → Developer mode → Load unpacked → `<source>/extensions/chromium`, then click **Reload** on the extension. In Firefox: `about:debugging` → This Firefox → Load Temporary Add-on → select `extensions/firefox/manifest.json`.
4. Start `python tests/browser-lab/server.py`; visit `http://127.0.0.1:8765/` in the corresponding browser. Press Play on the video, trigger the extensionless request, then open Media Lens. Check video/audio/ZIP/HLS candidates. Use the badge to open the full-tab workspace.
5. Open **Connection Doctor**. With OmniGet running, authenticated heartbeat should be connected and `Undelivered` should fall towards zero. Stop OmniGet and repeat: the local candidate list should remain visible and native `↧` downloads should still work. Restart OmniGet and re-pair if needed.
6. Try a fresh page and one opened before extension reload to check automatic reinjection. Try a page with an overlay video control to verify bubble visibility.
7. Execute the local smoke checks listed above. Then push and execute the complete GitHub Actions workflow. Only a successful Tauri build and your real browser test justify labeling the release fully working.

## Security and functional boundaries

- There is **no DRM bypass**. A `blob:` media element is not an actual downloadable URL; some authenticated streams, encrypted segment loaders or protected players will not expose a reusable direct resource. Media Lens can open and show visible requests, but must not claim every player can be saved.
- Passive resource discovery does **not** collect browser cookies. Explicitly initiated downloads may collect cookies and store them in `jobs.metadata_json` to enable authenticated transfers; treat this app data as sensitive and protect profile files. The 0.6.0 migration clears legacy passive-discovery cookies from `browser_resources`.
- Extension session cache includes visited resource URLs and page titles, not credentials. Session storage is bounded (up to 12 tabs ×160 resources, 90-minute recovery TTL) but not a permanent download archive.
- Automatic pairing authenticates privileged operations after a loopback bootstrap, but an originless local process or another installed extension with local-network access might interact with the bootstrap; this is not a hardened multi-user security boundary. A future native-messaging bridge with extension-ID pinning would provide stronger identity.
- Chrome/Firefox restricted pages (`chrome://`, `about:`, browser stores, some PDF viewers) cannot be scanned by ordinary content scripts. On compatible sites, click the extension action and explicitly scan; inspect permissions.
- Runtime performance and visual correctness still require testing on real user sites, Linux distros, proxies and browser versions.

## Source files of interest

- `extensions/chromium/background.js` and `extensions/firefox/background.js` — discovery, worker state recovery, pairing, downloads, reinjection.
- `extensions/*/content.js` — on-page radar and pointer/video geometry.
- `extensions/*/popup.js`, `popup.html`, `ui.css` — Media Lens and Connection Doctor.
- `src-tauri/src/bridge.rs`, `state.rs`, `commands.rs`, `db.rs` — Rust bridge status/port fallback and passive credential purge.
- `src/main.ts` — Web / IDM status and incremental radar updates.
- `tests/browser-lifecycle.test.mjs`, `scripts/test-content-dom.py`, `scripts/test-popup-dom.py`, `tests/browser-lab/` — reproducible tests.
