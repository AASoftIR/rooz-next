# OmniGet 0.14.1 — Telegram Search Recovery

This hotfix replaces the Chats and Media Vault chat pickers with an incremental, shared account catalog, adds paged global search and direct inspection of accessible paid posts. See `docs/TELEGRAM-SEARCH-0.14.1.md`.

Chat archives, accessible active and pinned stories, unlocked paid-media albums, recoverable auto-responder processing, bot live inbox, rule previews and advanced YouTube downloads. See [0.14.0 notes](docs/TELEGRAM-STUDIO-0.14.0.md) for verification and limitations. No Stars payment bypass or automatic purchase.

## OmniGet 0.13.0 — Network & Transfer Studio

Adds proxy profile imports, Xray preflight, resumable Telegram document downloads, bot command menus and HTTP checkpoint improvements. Retains bundled SQLite through rusqlite 0.41.1. See [0.13.0 notes](docs/NETWORK-TRANSFER-0.13.0.md). See [security hotfix notes](docs/SQLITE-SECURITY-0.12.1.md).


## 0.12.0 — Security, controls and performance

- **Privacy Center:** opt-in persistent input drafts, erase desktop discovery history, browser access controls, seven-day/about 5,000-item desktop discovery retention. Private databases/sessions remain unencrypted at rest.
- **Approved extension pairing:** locked by default; use Web / IDM → Extension / pairing → Allow one pairing (60s), then Re-pair in Media Lens, or manually copy the token. Old tokens rotate on first upgrade. Revoke all clients from desktop. Cookies are off by default and only forwarded for explicit captures when enabled in extension settings. Port changes may require approval again.
- **File Integrity:** calculate and copy SHA-256 for a completed Library file, optionally compare against a trusted publisher checksum. Hashing runs in a blocking worker rather than on the async command executor. This is not malware detection.
- **Transfer profiles and queue lenses:** Quiet / Balanced / Performance presets, status and engine filters, per-frame job-update batching; existing scheduler priority and per-host limits retained.
- **Browser resilience:** numeric loopback only, no redirects, bounded request sizes/cache/work, shared pairing attempts, timeouts and safe handling of uncertain capture replies. Social capture routing fixed. Remember/clear discovery controls.
- **Explicit routing:** a selected but unavailable proxy does not silently become direct for the managed transfer paths. This is not a system-wide kill switch; running transfers and browser requests may use different routes.
- **Public repository checks:** source and Git history scanning, separate npm/Cargo/Python audit workflow, Dependabot, trusted-branch Serv00 and signing, contribution and security policies.

Read [the release report](docs/TRUST-PERFORMANCE-0.12.0.md), [security policy](SECURITY.md) and [browser setup](packaging/BROWSER-EXTENSIONS.md). Native builds, dependency audit results and a full review of your actual Git history are required before changing repository visibility. Older release notes below describe historical behavior and may be superseded.

## 0.11.0 — What changed in the actual code

- **Smart Scheduler:** true priority-based dispatch (Urgent / High / Normal / Low), fairness by website/Telegram account, a live 1–8 jobs-per-host limit and a 1–16 global limit that no longer requires an application restart. No more 10,000 wake messages at startup; the scheduler consults persisted jobs and fills available slots.
- **Queue Command Center:** live aggregate throughput, active/waiting counts, bulk priority editing, visible priority flags, lightweight job-update indexing, debounced search and incremental rendering of 120 jobs at a time rather than allocating all 800 job rows at once.
- **History export:** user-selected CSV/JSON reports of up to 50,000 terminal jobs including status, source hostname, sizes, priority and timestamps. Raw URLs, cookies, authentication headers, filesystem paths and error details are *not* exported. CSV cells guard against spreadsheet formula injection.
- **DB hot path:** progress updates use a single SQLite UPDATE with partial-field semantics, avoiding the previous `SELECT *` and JSON metadata parse before each update. `Some(None)` still clears nullable errors/timestamps; a regression test executes the production SQL and verifies the behavior.
- **Browser Media Lens:** large-page links are scanned in short background slices after the first 360 rather than processing 2,200 links synchronously; repeated OpenGraph preview lookups and resource comparisons are cheaper; frame thumbnail budgets are no longer wasted on poster-backed/invalid videos. Chromium and Firefox remain byte-identical.
- **CI:** new `tests/test-scheduler-performance.py` checks real SQL behavior, stable persisted priority order and feature integration. All previous Tauri API/core/Dialog version pins and Serv00-only publication remain intact.

There are no invented speed benchmarks: actual downloads, native Cargo/Tauri compilation and authenticated social/Telegram tests require a full Linux runner or installed app. See [the engineering report](docs/SCHEDULER-0.11.0.md) for limits and detailed verification.

## 0.10.1 — Arch/Tauri CI build fix

- **Root cause:** npm `@tauri-apps/api` was `^2.8.0` (which floated to 2.13.0) while Cargo `tauri = "2"` resolved to 2.12.7. Tauri requires the core JS API and Rust crate to share a major/minor release.
- **Compatible pins:** `@tauri-apps/api 2.12.5`, `@tauri-apps/cli 2.12.6`, Rust `tauri =2.12.7`, and `tauri-build =2.7.6`. The JS and Rust Dialog plugins are both pinned to `2.8.4` because plugin patches must also match. The leading `=` on Rust crate requirements is essential: otherwise Cargo treats a bare version as a caret range.
- **CI guard:** before downloading/building native dependencies, `tests/test-tauri-versions.py` rejects unbounded pins and simulated core, CLI, or Dialog version mismatches; after `npm install`, `scripts/tauri_versions.py --installed` verifies the actual installed npm versions. `scripts/check-project.py` also includes the guard.
- All existing downloader, browser Media Lens, social, Telegram, proxy, and Serv00 behavior is unchanged. This fixes the **reported pre-build version check**, not an unverified claim that all native compilation and live downloads succeed.
- Upload this **complete** source tree to GitHub and rerun the Arch workflow; changes in this archive are not automatically applied to your GitHub repository. If your checkout includes a previously generated `package-lock.json` or `Cargo.lock` from a different version, regenerate it so the pins and resolved dependencies agree.

### Quick check

```bash
python3 scripts/check-project.py
python3 tests/test-tauri-versions.py
npm install --no-audit --no-fund
python3 scripts/tauri_versions.py --installed
npm run tauri -- build --no-bundle
```

## 0.10.0 — What actually shipped

- **Social Studio:** inspect and queue public Instagram post/reel/story links and X/Twitter status videos with yt-dlp, see metadata/thumbnail previews, select a browser-cookie profile and optional MP3 extraction. Pasted social links and browser extension candidates now use the media engine instead of downloading HTML as HTTP.
- **Download Intelligence:** a dedicated 14-day completed-volume chart, success/failure counters, per-engine source mix and actionable recommendations based on real queue errors (no external analytics or fabricated speeds).
- **Telegram bot sessions:** sign in with a BotFather token and Telegram API ID/hash, then use the existing Telegram chat/media/automation workspaces within the bot's Telegram permissions. Bot tokens are not stored after authorization; Telethon keeps its local session.
- **Optional Xray Core:** paste a full Xray JSON configuration, start an installed Xray binary as a managed loopback-only SOCKS sidecar on `127.0.0.1:10819`, and choose whether OmniGet's transfer engines use it. Existing v2rayN SOCKS on 10808 is supported without starting a core. The JSON must be compatible with your installed Xray version: share links and proprietary subscription formats need conversion first.
- **Browser improvements:** detect social post URLs and thumbnails even when no direct MP4 URL is exposed; expose the inline OmniGet action when hovering social post links; route those captures as media, not HTML. Do not offer misleading native HTML download for extractor-only pages; keep Chromium/Firefox scripts identical. New batches coalesce expensive UI refreshes.
- **CI:** continues uploading via Serv00, never GitHub artifact storage. New social/extension regression tests run on the Arch workflow.

This is source code, not a verified installed application. Native Cargo/Tauri/TypeScript compilation and live authenticated Telegram/social/Xray transfers need real Linux and authorized accounts; synthetic tests cannot guarantee every provider's current extractor works. See `docs/INTELLIGENCE-0.10.0.md`.

## 0.9.1 — Serv00-only CI publishing hotfix

- Removed GitHub Actions `upload-artifact` storage entirely; quota errors cannot block publishing.
- The trusted workflow now publishes the whole `ci-dist/` directory directly through the established Serv00 PHP upload endpoint. Missing credentials or upload failures are visible build failures.
- Added HTTPS enforcement, per-file SHA-256/size metadata, a dependency-free uploader regression test, and an optional hardened PHP receiver in `deployment/serv00/`.
- Fork pull requests never receive upload credentials or publish release files.
- Setup and operational troubleshooting: `docs/SERV00-RELEASE-PUBLISH.md`.

## What's new in 0.9.0

- **Smart Queue Control:** the desktop overview shows failed and paused download counts, contextual failure guidance, and explicit retry, resume, and Download Doctor actions. It does not silently retry a failing job.
- **Command Center 2.0:** open it from the top bar or Ctrl/⌘ K. Search workspaces, recovery actions, recent downloads, and settings; use arrow keys and Enter, or paste a full URL for source-aware routing.
- **Smart Paste:** pasting 2–100 valid HTTP(S) URLs into the quick-add field opens Quick Batch with those links staged for review. Existing batch drafts are preserved.
- **Library repair:** Open and Folder now use the indexed library record's disk path, even if the corresponding job is no longer in the current queue. Missing files have disabled actions. Rapid Library searches ignore stale query responses.
- **Media Lens Intelligence:** live website filtering, thumbnail-only mode, source badges, source sorting, select-visible-media action, and copyable M3U playlists. All are local UI operations, with no new permissions or external service.
- **Media discovery:** Schema.org VideoObject and AudioObject provide thumbnails, names and durations; Open Graph media with extensionless URLs is recognized; lazy HLS attributes are supported. Prioritized player scans and bounded incremental link scanning find media far down large pages without a long synchronous DOM walk.
- **Regression coverage:** a dependency-free Node VM test exercises real Chromium and Firefox content scripts against extensionless videos, JSON-LD posters, HLS lazy attributes and links beyond the old scan cutoff. CI runs it before packaging.

The actual downloader remains the existing Rust HTTP engine plus yt-dlp and Telegram worker. This release **does not claim measured throughput gains**, universal video extraction, DRM bypass, or a completed native/Tauri integration test. See `docs/SMART-WORKSPACE-0.9.0.md` for exact verification and remaining work.

## Previous changes in 0.8.0


**Unified desktop interface:** a locally authored dark design system with compact navigation, mint/iris accents, semantic SVG icons, accessible focus states and reduced-motion support. Transfer Pulse shows lightweight local speed samples from existing job events.

**Media Lens:** larger thumbnail-first media cards, expanded full-tab view from the toolbar popup, selected-link copying, stable selections on rescans, scroll-position retention, keyboard shortcuts and visible actions within the browser popup's 600px height budget. The inline video button has updated contrast and interaction feedback.

**Core behavior preserved:** same Rust/Tauri queue and downloader, YouTube/yt-dlp, Telegram/Telethon and MV3 discovery bridge; no invented speed gains or DRM bypass. See `docs/DESIGN-SYSTEM-0.8.0.md` for the exact implemented changes, references and verification limits.

## Previous changes in 0.7.0

**Browser extensions:** Media Lens displays thumbnail images (HTML video poster, Open Graph/Twitter preview, YouTube page artwork, and a bounded same-origin video-frame fallback), durations, and live candidate refresh. It now recognizes YouTube watch/Shorts/live pages, follows single-page-app navigation, limits mutation scan work, and preserves metadata after browser worker restarts. Avoids private/cross-origin/DRM frame capture.

**Desktop downloader:** smooth HTTP speed display and more adaptive segmented connection count for large files, preserving existing throttling fallback. These changes have not been speed-benchmarked on a live server.

**YouTube:** configurable subtitle languages, per-destination download archive, split chapters, save description, and consistent routing for page captures from the extension. yt-dlp and FFmpeg are required.

**Telegram:** read-only session overview, account switching, correctly prompts for 2-step verification, sanitizes account listings, stages downloads before atomic publication, and uses chat/message IDs to prevent duplicate filename collisions. No live Telegram session testing was performed.

**Tests:** synthetic Chromium-rendered thumbnail and popup tests, lifecycle metadata preservation, Telegram filename safety, and CI source-level validation. See `docs/MEDIA-INTELLIGENCE-0.7.0.md`.

**Validation limit:** Local frontend and browser tests pass; full native Rust/Tauri compilation and live installed extension/Telegram/YouTube transfers still need GitHub Actions and real user-authorized accounts.

---


OmniGet is a Linux/Arch desktop download manager that keeps **general web/IDM-style downloads, YouTube/media, and Telegram** in one application without flattening them into the same workflow. Each source has its own workspace and engine, while jobs share a persistent queue, library, lists, history, scheduling, network settings, and post-processing.

## 0.6.3 — Tauri resource glob / clean CI checkout fix

- A tracked `src-tauri/resources/bin/README.md` now satisfies the
  `bundle.resources` glob even before CI builds/downloads the tool executables.
- `scripts/check-project.py` validates that every configured Tauri resource glob
  matches an existing file before starting Cargo.
- `tests/test-tauri-resources.py` reproduces the clean checkout failure and
  verifies the difference between an ignored dotfile and a real matching file.
- CI runs the resource regression before Rust compilation; generated binaries
  (`yt-dlp`, `telegram-worker`, `web-lab-worker`, `deno`) remain untracked.
- See `docs/TAURI-RESOURCE-GLOB-FIX-0.6.3.md` for technical notes and
  validation limits.

## 0.6.2 — Rust bridge ownership + fast-fail CI hotfix

- Fixed Rust E0382: the Axum router now owns a `BridgeState` clone, while
  bridge startup retains the original state for listener health events and
  fallback-port settings persistence.
- Added a preflight regression guard for accidental reintroduction of
  `.with_state(bridge)`. The negative-control test confirms it catches the bug.
- Moved `cargo fmt` and `cargo test` ahead of the expensive Telegram sidecar,
  yt-dlp and Deno downloads in CI, so native errors surface earlier.
- See `docs/BRIDGE-OWNERSHIP-FIX-0.6.2.md` for details and validation limits.

## 0.6.1 — Browser-lab CI reliability hotfix

- **Fix for the November 7 CI failure:** the browser lab now generates its test ZIP in memory using Python's standard library, avoiding the `*.zip` `.gitignore` rule that prevented `tests/browser-lab/sample.zip` from being committed. Both `/sample.zip` and `/api/attachment` work in fresh Git clones.
- **Accurate HTTP media test routes:** the synthetic server handles `HEAD` plus `Range` requests properly, including valid `206` and invalid `416` responses, for its extensionless MP4 and synthetic ZIP endpoints.
- **Stronger regression tests:** the CI fixture test checks the ZIP signature, archive integrity, attachment headers, content lengths, and byte-range responses. There is no binary ZIP test asset to distribute or commit.
- **Existing 0.6.0 application and browser behavior stays unchanged** apart from version metadata; this is a targeted CI/test-lab fix. Full native build still needs GitHub Actions validation.

See `docs/BROWSER-LAB-FIX-0.6.1.md` for diagnosis, test evidence, and patch instructions.

## What's new in 0.6.0 — Browser Reliability Rebuild

**Browser interaction is a first-class interface rather than an invisible side channel.**

### Verified changes in this source release

- **MV3 worker survival:** a bounded, credential-free media cache and undelivered queue are stored in extension session storage and recovered after a Chromium service-worker restart. Large batches now drain without losing the tail.
- **Local-first Media Lens:** scanning and browsing media results no longer block on a slow/offline desktop bridge. Existing tabs without a content script are reinjected automatically when possible. A separate **desktop-sized Media Lens tab** preserves the source-tab ID.
- **More reliable inline video capture:** hover/click over player overlays and embedded frame players; script reinjection is idempotent. `blob:` and DRM playback are not treated as downloadable URLs.
- **Connection Doctor:** extension diagnostics identify local bridge availability, capture mode, feature toggles and undelivered candidates; one-click Re-pair and a token-free diagnostics copy are provided.
- **Bridge port failover:** the Rust loopback server tries ports 17991–18000 if its configured port cannot bind, persists the actual port and exposes its listening state to the desktop.
- **Browser fallback:** for ordinary HTTP(S) files/videos/audio, the Media Lens can open the browser's own Save dialog when OmniGet isn't running; these explicitly requested downloads bypass automatic interception.
- **Less desktop lag:** incoming discovery events update only the Media Radar table and counters, not the entire Tauri page, preserving active search/filter/selection.
- **Privacy:** passive discovery no longer collects or persists cookies. Explicit OmniGet captures still obtain the required browser cookies on demand. Existing job metadata created by older releases may contain sensitive cookies; protect local storage.
- **Reproducible test media:** `python tests/browser-lab/server.py` starts an isolated HTML5 MP4/HLS/iframe/attachment test page at `http://127.0.0.1:8765/`.

**Validation:** pure-JS lifecycle tests, bridge tests, Chromium DOM smoke tests for both on-page controls and both popup variants, Python Smart Browser/fixture/CI checks pass locally. Actual installed-extension-to-Tauri and native Rust/Tauri builds could not be exercised here; see `docs/BROWSER-RELIABILITY-0.6.0.md` for the exact validation boundary.



- **Real on-page controls for HTML5 video and direct downloadable links.** Hover a video or direct PDF/ZIP/media link to see **Download video / Download file**. Sources backed by `blob:` or DRM are not misrepresented as ordinary downloadable URLs; the control points to deeper analysis instead.
- **New Media Lens extension popup** with in-tab video/file/stream lists, source type filters, filename/domain search, per-resource Download/Copy, selectable batch capture (20 at a time), and site-independent discovery even while the desktop app is offline. Popup rendering uses safe DOM APIs rather than injecting page metadata into HTML.
- **New Media Lens desktop dashboard** featuring a compact radar graphic, meaningful counts and a best-candidates filter (video/audio/direct files/HLS/DASH). Unrelated JS images and tracking resources are de-prioritized.
- **Faster incremental scanning**: changes are processed from mutated DOM subtrees, not a full DOM scan on every mutation. A bounded resource cache and metadata fingerprinting stop repeated scan/upload loops.
- **Offline delivery repair**: pending `/discover` batches are cached in browser session storage and retried across service-worker restarts. Manual Scan is nonblocking even if the app is offline.
- **Verified browser controls**: offline/online queue, dedup, automatic capture, and per-video control have deterministic tests; a DOM integration test runs in headless Chromium without installing the extension. The full packaged MV3-to-desktop flow still needs testing on a real target installation.
- **Security alert cleanup**: obsolete, unused urllib3 2.1.0 dependency removed from `legacy/telegram-cli/requirements.txt` (the CLI never imported it); python-dotenv raised to the security-fixed 1.2.2. `asyncio` and `pathlib` entries removed (standard library). This should clear the nine alerts sourced from that manifest after Dependabot re-scans the commit.

**Limitations:** DRM/EME streams, native browser players, opaque `blob:` sources, and signed expiring CDN URLs are not guaranteed downloadable. Passive discovery does **not** store cookies; explicitly accepted download jobs may contain cookies in SQLite job metadata to support authenticated requests. Treat the app data directory as sensitive.

Run tests locally:

```bash
node tests/browser-bridge.test.mjs
node tests/browser-lifecycle.test.mjs
python tests/test-browser-lab.py
python scripts/check-project.py
python scripts/smoke-web-lab.py
python scripts/test-content-dom.py   # optional, requires python-playwright + /usr/bin/chromium
npm run check
```


### Firefox lint hotfix (0.5.2)

The inline Media Lens radar badge now uses `createTextNode`, `createElement` and `textContent`, rather than assigning a template literal to `innerHTML`. This fixes Firefox add-on linter `UNSAFE_VAR_ASSIGNMENT` at `extensions/firefox/content.js:164` without weakening `--warnings-as-errors`. A regression check runs before the linter, and the Chromium and Firefox implementations remain equivalent.

## What 0.4.0 changes

### Core reliability repair

- **Large HTTP downloads no longer have a 180-second global request timeout.** Header/probe timeouts and body-idle timeouts are separate, so a healthy multi-gigabyte transfer can run for hours without being killed simply for taking longer than three minutes.
- **Single-stream downloads recover from transient failures.** Stalls/timeouts/resets and retryable 429/5xx responses are retried automatically instead of turning one temporary network hiccup into an immediate failed job.
- **Dead explicit localhost proxies fail fast.** If a configured `127.0.0.1`/`localhost` proxy is not listening, HTTP and YouTube report that in under a second with guidance instead of sitting in Starting until network timeouts expire.
- **Segmented HTTP progress is live per network chunk.** Range workers write directly into the preallocated partial file and update shared byte counters continuously instead of buffering a whole chunk before the UI moves.
- **Range fallback is automatic.** If a server advertises/appears to support ranges but ignores a real range request, OmniGet discards the incompatible segmented partial state and retries as a normal stream.
- **Failure messages keep the real cause.** The first useful range/network error is preserved instead of being overwritten by sibling-worker cancellation; HTTP status, final URL, proxy hints and a compact server response are retained in job history.
- **Starting is a real phase.** HTTP probing and yt-dlp extraction/authentication use `starting`; the dashboard counts it as active instead of showing a misleading frozen 0% download.
- **YouTube progress is parsed from stdout and stderr.** yt-dlp commonly emits progress on stderr; OmniGet now consumes both, explicitly disables simulation, uses bounded retry delays and switches to `downloading` only when media transfer actually starts.
- **Automatic YouTube cookie fallback is targeted.** OmniGet only rotates to another browser profile for authentication/cookie failures; an unrelated extractor error no longer triggers several serial profile timeouts.
- **Browser discovery self-heals.** Extensions discover the loopback bridge, pair with explicit approval (since 0.12), heartbeat the desktop app, scan all frames, observe response headers and DOM/Performance resources, and expose a live per-tab discovery badge.
- **IDM-style offers wait briefly for real browser metadata.** Ask mode pauses immediately, then hydrates the browser download item for filename/final URL/MIME/size before opening OmniGet's focused window instead of showing a half-empty early event.
- **Smart Browser sees more real pages.** Playwright enables download events, blocks service workers during analysis so network requests remain observable, scans every frame and merges those results with the safe shallow crawler. Relative JSON-LD `contentUrl`/`downloadUrl` values are resolved correctly, including resources found through crawled iframes.

### Five new power features

1. **Download Doctor** — preflight a URL before queueing it: redirects, MIME, size, range support, ETag/Last-Modified, proxy route, latency, suggested connections and selected engine are shown immediately.
2. **Mirror failover** — add alternate URLs for one file; OmniGet tries the primary then mirrors in order while preserving one queue item and one destination.
3. **Adaptive connection tuner** — the HTTP engine caps worker count by file size/chunk count instead of blindly opening the configured maximum for every tiny file.
4. **Extension health + port recovery** — the app shows whether the extension has been seen recently; the extension searches the configured/default nearby bridge ports and re-pairs itself after stale settings.
5. **Deep Frame Radar** — live browser discovery now covers subframes, lazy DOM mutations, `srcset`, JSON-LD/media metadata, Performance entries, network response MIME/disposition data and Playwright download events, then de-duplicates them into one selectable resource view.

### Web / IDM workspace

- **Real Download File Info window.** Browser Ask mode pauses the browser download and opens a separate focused, always-on-top Tauri window. Closing the window rejects the offer immediately so the browser can resume instead of waiting for a timeout.
- **Automatic browser interception.** Chromium-family and Firefox extensions can run in Ask, Auto, or Off mode. Captures can carry filename, referrer, cookies, user agent, page title and source URL.
- **Media Radar.** The extension observes response headers, DOM media/link elements, `srcset`, Performance API resources, lazy DOM changes and HLS/DASH manifests. Resources are indexed in OmniGet per page and can be searched, filtered and batch queued.
- **Streaming manifests are real media jobs.** HLS (`m3u8`) and DASH (`mpd`) captures are routed through yt-dlp with captured request headers instead of being saved as tiny manifest text files. No DRM bypass is attempted.
- **Scan page / selected links.** Right-click a page to discover downloadable content, or select part of a page and send only links found in that selection to Media Radar.
- **Smart Page Grabber.** A separate PyInstaller/Playwright worker opens a Chromium-family browser headlessly, observes network traffic, DOM/performance resources, auto-scrolls lazy pages, can click only passive “load more/show more” controls, and can supplement the current page with a shallow same-origin crawler (depth 0–2). Include/exclude regex and relevance scoring build a selectable resource list.
- **Saved Grabber projects.** Store recurring page-analysis targets and filters for later reuse.

### Accelerated general downloads

- Rust/reqwest range downloader with 1–32 adaptive workers, keep-alive connection reuse, retries/backoff, preallocated partial files and resume manifests.
- User-created download lists, multi-select queue actions, persistent crash recovery, exact per-job errors and indexed library/history.
- Turbo/Balanced/Quiet/Custom bandwidth profiles.
- Smart category folders for common video/audio/document/archive/image/program extensions.
- Duplicate URL policies and optional SHA-256 verification when the job includes an expected checksum.
- Optional archive extraction after a successful download using `bsdtar`/`7z` when available.
- Schedules can resume lists and optionally suspend/hibernate/shutdown when scheduled work finishes; RTC wake support depends on Linux/firmware permissions.

### YouTube Studio

- Inspects before downloading; individual videos, Shorts, streams and playlist containers are visible/selectable instead of blindly downloading a whole channel.
- Channel Lens merges Videos / Shorts / Streams / Playlists and de-duplicates entries.
- Persistent YouTube draft state when switching tabs.
- Automatic browser-cookie discovery scans actual Firefox and Chromium-family cookie databases, including common Flatpak paths, and uses the newest usable profile first.
- Manual browser/profile or Netscape `cookies.txt` modes are also available.
- Bundled current yt-dlp + Deno runtime in CI, concurrent fragments, continuation, thumbnails/metadata, subtitle/auto-subtitle embedding, SponsorBlock marks, quality presets and audio-only output.
- HTTP/SOCKS explicit proxy support; normal system/TUN VPN routing works without configuring a proxy in OmniGet.

### Telegram Vault

- Multiple independent local Telethon sessions, normal code/2FA login, and safe import of an existing `.session` copy.
- Dedicated **Downloads**, **Chats**, **Search**, and **Accounts** sections.
- Batch `t.me` message links, including `/c/...` private-chat links that the selected account is already authorized to open.
- On-demand chat/message loading, in-app text chat, media browser, previews, media filters and multi-select queueing.
- Server-side search of **Saved Messages** or **all accessible chats** without loading every conversation into the WebView.
- Media watchers with chat, media type, caption regex, folder/list, interval and persistent message cursors.
- Conditional private-message responders with Contains / Equals / Starts with / Ends with / Regex matching, reply templates (`{message}`, `{sender}`, `{chat}`), optional matched-media queueing and cursor-based processing. A new responder initializes at the current newest message so enabling it does not reply to old chat history.
- Automations run only while OmniGet is open; no background Telegram daemon is installed.

### Media Lab

FFmpeg/ffprobe tools include MP3/FLAC/WAV/AAC/Opus extraction, MP4/MKV remux, H.264/H.265/AV1 encode, mobile/1080p/4K presets, custom resize/FPS, lossless and frame-accurate clips, rotate/flip/crop/speed/slow motion/denoise, GIF, thumbnail, frame sequence, waveform, loudness normalization, mute, subtitle extraction/burn-in, watermarking, audio+video merge and two-file concat. Media probe displays streams/chapters before conversion.

### Desktop UX

- Source-specific pages remain separate: **Web / IDM**, **YouTube**, **Telegram**, plus unified Queue/Library/Automations/Media Lab.
- Apple-inspired translucent panels, segmented controls, rounded surfaces and compact focused dialogs without sacrificing native dark-theme readability.
- `Ctrl/⌘ K` command palette, `Ctrl/⌘ L` global add, `Ctrl/⌘ 1` Web/IDM, `Ctrl/⌘ 2` YouTube, `Ctrl/⌘ 3` Telegram, `Ctrl/⌘ J` Queue.
- Every main page owns its vertical scrolling; the shell does not clip lower Settings/Tools sections in WebKitGTK.

## Additional workflow features carried into 0.4.0

The rebuild deliberately includes useful ideas common to full desktop download managers: Media Radar resource capture, shallow site grabbing, selected-link scanning, saved grabber projects, smart categories, bandwidth profiles, duplicate handling, checksum verification, post-download extraction, command-palette navigation, persistent page drafts, page-aware browser handoff, and source-specific queue filtering. These are local workflow features; OmniGet does not implement DRM bypass or access-control circumvention.

## Architecture

- **Tauri 2 + Rust + TypeScript/Vite** desktop shell
- **SQLite/WAL** persistence
- **reqwest/Tokio** accelerated HTTP engine
- **yt-dlp + Deno + FFmpeg** media stack
- **Telethon + cryptg** PyInstaller Telegram worker
- **Playwright** PyInstaller Smart Browser worker (uses an installed Chromium-family browser; falls back to a static parser/crawler)
- Loopback browser bridge on `127.0.0.1` protected by a random pairing token

## GitHub Actions / Arch build

The project is designed to build in GitHub Actions. The workflow:

1. Checks out the repository, bootstraps Arch from several independent HTTPS mirrors with automatic full-transaction retry, and runs repository invariants.
2. Type-checks and builds the frontend and validates browser extensions before expensive native compilation.
3. Builds `telegram-worker` and `web-lab-worker` with PyInstaller; downloads yt-dlp and Deno.
4. Runs Rust tests and the production Tauri build.
5. Builds and validates a real Arch ALPM package with unprivileged `makepkg`.
6. Packages Chromium/Firefox extensions; optional AMO secrets produce a signed Firefox XPI.
7. Publishes every file in `ci-dist/` directly to your Serv00 PHP endpoint. **GitHub Actions artifact storage is not used**, so a filled Actions artifact quota cannot block publishing.

Required GitHub repository Actions secrets for trusted `push` and `workflow_dispatch` builds:

```text
SERV00_UPLOAD_URL
SERV00_UPLOAD_TOKEN
```

Optional Firefox signing:

```text
AMO_JWT_ISSUER
AMO_JWT_SECRET
```

The uploader POSTs every build artifact, including `SHA256SUMS.txt`, to `${SERV00_UPLOAD_URL}?api=upload` with a Bearer token, SHA-256, exact byte count and repository/branch/commit/run metadata. An upload failure fails the publish step instead of producing a misleading green release. Pull requests still run build checks, but never publish or receive Serv00 secrets. If your PHP endpoint is not yet installed, a reference receiver is included in `deployment/serv00/upload.php` with deployment instructions in `docs/SERV00-RELEASE-PUBLISH.md`. Existing endpoints accepting multipart `file` remain compatible. See also `docs/BUILD-FIX-0.5.1-FA.md` for historical CI diagnostics.

## Install on EndeavourOS / Arch

After the GitHub workflow finishes:

```bash
sudo pacman -U ./omniget-0.6.3-1-x86_64.pkg.tar.zst
omniget
```

The Arch package includes `yt-dlp`, `deno`, `telegram-worker` and `web-lab-worker` under `/usr/lib/omniget/resources/bin`. Runtime package dependencies include WebKitGTK 4.1, GTK3 and FFmpeg.

## Browser extensions

See `packaging/BROWSER-EXTENSIONS.md`. Chromium/Chrome/Brave use **Load unpacked** after extracting the generated ZIP. Firefox can load the source temporarily from `about:debugging`; a permanent normal Firefox install requires a Mozilla-signed XPI.

## Development

```bash
npm install
npm run check
npm run tauri -- dev
```

For a production-style binary use the Tauri CLI (`npm run tauri -- build --no-bundle`), not bare `cargo build --release`; the project includes a build guard to prevent accidentally packaging the development `localhost` WebView.

## Boundaries

- Only download content you are authorized to access and follow applicable site/service rules.
- Telegram support uses the permissions of your own authenticated account and does not join/bypass inaccessible chats.
- Browser/Smart Browser capture does not bypass DRM.
- Browser network capture cannot reproduce every encrypted/private media pipeline; unsupported resources should remain with the site/browser.
- A completely powered-off laptop can only wake if its firmware and Linux permissions support the requested RTC behavior.
