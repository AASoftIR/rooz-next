# OmniGet product vision — v0.3

OmniGet is not three old GUIs placed inside tabs. It is one Linux download command center with a shared persistence/queue layer and three first-class acquisition environments.

## 1. Web / IDM

The browser is an input sensor, not a clipboard accessory. Normal downloads can be intercepted automatically. Ask mode must produce a **separate focused always-on-top Download File Info window** with destination/list/start controls; Auto mode sends the download directly to the queue. The browser extension also observes downloadable page resources and streaming manifests, exposes a Media Radar, supports page scanning and selection scanning, and safely falls back to the browser whenever OmniGet is unavailable or rejects a capture.

The Smart Page Grabber is the deeper discovery tool: Playwright/network/DOM/performance analysis, lazy-page scrolling, passive load-more expansion, regex/query filters, shallow same-origin crawling and reusable projects. It must never automate login/purchase/submit flows or claim DRM bypass.

## 2. YouTube

YouTube remains a studio, not a generic URL row. Inspect first; show video/Short/stream/playlist choices, thumbnails and metadata; persist the input/result state across navigation; use authenticated browser cookies automatically when available; provide explicit quality/audio/subtitle/SponsorBlock options; handle large channel collections without blocking the UI.

## 3. Telegram

Telegram remains its own Vault: Accounts, Downloads, Chats and Search. It must handle private chats/channels the logged-in account already has access to, support batch message links and a media browser, and keep chat loading on-demand. Search must cover Saved Messages or all accessible chats. Automations include media watchers and conservative conditional private-message responders with cursor initialization so enabling a rule never replays old messages.

## 4. Shared download core

All sources use a durable SQLite/WAL job/list/history model with batch actions, crash recovery, exact errors, list scheduling, category routing and post-processing. HTTP downloads use adaptive ranges/resume/connection reuse. HLS/DASH captures use the media engine, not the raw HTTP engine. Explicit proxies must be opt-in; a normal TUN/system VPN naturally carries traffic.

## 5. Media Lab

The media workspace should replace routine one-off FFmpeg terminal commands: probing, extract/remux/encode/resize/clip/rotate/crop/speed/denoise/GIF/frame/waveform/audio-normalization/subtitle/watermark/merge/concat workflows. Long-running work cannot block WebView navigation.

## 6. UX

The application should feel desktop-native and clear: source-specific workspaces, translucent/rounded Apple-inspired surfaces, keyboard command palette/shortcuts, focused dialogs, persistent drafts, readable errors, and no clipped/non-scrollable pages. Visual effects must not trade away performance.

## 7. Engineering rules

- Never run yt-dlp, Telegram downloads, Playwright or FFmpeg on the UI thread.
- Prefer indexed database queries to rescanning the filesystem or entire Telegram account.
- Do not publish an Arch artifact unless `makepkg` + `pacman -Qip` validation succeeds.
- Production Tauri builds must embed `frontendDist`; never ship a localhost-dependent binary.
- GitHub build uploads use the custom Serv00 uploader (`SERV00_UPLOAD_URL`, `SERV00_UPLOAD_TOKEN`), not GitHub `upload-artifact`.
- Add regression/invariant checks for failures that previously reached the user.
