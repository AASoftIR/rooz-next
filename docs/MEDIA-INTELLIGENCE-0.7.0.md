# OmniGet v0.7.0 — Engineering Analysis and Feature Implementation

## Baseline and scope

Based on actual v0.6.3 full source code, not a fresh application. Existing modules include Tauri/Rust service and SQLite persistence, Axum loopback Bridge, HTTP range downloader, yt-dlp/FFmpeg YouTube engine, Python Telethon worker, and paired Chromium / Firefox Manifest V3 integrations. The updates below were applied to these modules.

## Architecture and findings

| Component | Concrete pre-existing weakness | Implementation in v0.7.0 |
|---|---|---|
| Browser content scripts | Only textual media candidates, no previews | Video poster, Open Graph/Twitter preview, YouTube fallback art, bounded frame snapshot, duration |
| Browser background worker | Recovered cache lost poster/duration fields | Validated thumbnail and duration metadata carried through deduplication, worker restart, persistent bounded cache |
| Media Lens popup | Generic icons with no visual discrimination | Thumbnail cards, duration labels, lazy loads, text-only DOM insertion |
| Browser dynamic pages | Scanned too often and could miss SPA transitions | Bounded mutation processing, URL-change checks, cached-resource refresh |
| YouTube browser capture | Watch-page URL could be treated as HTML/file | Central Rust page classifier and consistent yt-dlp routing for bridge, offer, bulk capture |
| YouTube downloaded output | Missing archive, language and chapter controls | yt-dlp download archive, split chapters, descriptions, subtitle language patterns |
| HTTP download engine | Large files had conservative connection ceiling; speed jitter | Adaptive 32 range cap for 2+ GiB and EWMA progress (existing 429/503 fallback preserved) |
| Telegram downloads | Same names could collide, incomplete transfers could look finished | Stable per-peer message filenames, private staging file, atomic publish after completion |
| Telegram account UI | Incomplete session visibility; 2FA state could be mistaken for success | Read-only authorization/session overview, account switching, explicit password prompt |
| Telegram information exposure | Account list included API hash and session path | Sanitized account list response to frontend |

## Significant defect found by new tests

An empty media preview string was passed into JavaScript `new URL('', document.baseURI)` and incorrectly resolved to the page base URL. On later passive scan rows, that placeholder overwrote a real poster. Both content scripts now reject empty preview data before URL resolution, and the DOM regression asserts that `video.poster` survives subsequent performance resource scans. This was reproduced, fixed and tested in Chromium DOM simulation.

## Thumbnail trust and privacy boundaries

Only bounded HTTP/HTTPS preview URLs or small in-page JPEG data are accepted; filenames are inserted via `textContent`; image elements are lazily decoded and have no-referrer policy. Canvas fallback has a tiny budget and catches protected/cross-origin video errors. No screenshot pipeline for DRM or arbitrary blob streaming is implemented. Third-party preview URLs can still result in a request from the browser; the extension does not upload video frames to a server.

## What the improvements do not mean

- HTTP throughput cannot exceed network/server limits and no benchmark was run. Max concurrency is bounded; over-parallelizing can slow transfer.
- Telegram transport still follows Telegram per-client limits. There is no multi-session striping or claimed acceleration beyond Telethon and pre-existing `cryptg` in CI.
- Telegram partial staging is **not** byte-accurate resume. Failed partials are replaced on a fresh attempt.
- YouTube downloading requires a maintained yt-dlp and FFmpeg runtime and permission to access the media; the archive may skip files already recorded as downloaded.
- A YouTube watch page is sent to yt-dlp; browser native save is disabled for it. DRM/Widevine content remains unsupported.
- Rust/Tauri, Firefox web-ext lint, and live logged-in Telegram / YouTube downloads were not executed in the local environment. GitHub Actions must verify native build.

## Regression commands

```bash
python scripts/check-project.py
tsc --noEmit
node tests/browser-bridge.test.mjs
node tests/browser-lifecycle.test.mjs
python scripts/test-content-dom.py
python scripts/test-popup-dom.py
python tests/test-telegram-safety.py
python tests/test-browser-lab.py
python tests/test-tauri-resources.py
python tests/test-arch-bootstrap.py
python scripts/smoke-web-lab.py
# Only in a configured Rust + Tauri environment:
cargo test --manifest-path src-tauri/Cargo.toml
```

## Real-world acceptance test

1. Build the full source via GitHub Actions, confirm native Rust and Firefox lint jobs are green.
2. Upgrade both desktop and browser extension to 0.7.0; remove earlier extension version.
3. Use `tests/browser-lab` to verify video poster + Media Lens item + Bridge capture into desktop.
4. Test YouTube watch and Shorts URLs, then verify output archive, subtitles and chapter options using a video you may lawfully save.
5. Test Telegram account status, 2FA session sign-in, media preview, one download and interrupted transfer behavior with your account.
6. Compare small and large direct HTTP files on your connection, adjust settings, and check fallback on a rate-limiting server.

## Next engineering priorities (not falsely claimed as complete)

1. End-to-end browser extension installation with CI-controlled Chromium and localhost Tauri bridge.
2. Source-specific preview extraction/thumbnail caching for manifest-only videos without storing sensitive URLs; add a bounded preview disk cache.
3. Download speed benchmark suite with local HTTP range server and configurable latency/rate-limits.
4. Telegram export planner, automated safe naming templates, progress persistence and true resumable file chunks with checksum checks.
5. Better mobile/dynamic player targeting with player shadow DOM inspection subject to browser security restrictions; permissions review.
6. Browser UI accessibility audit and load/perf budgets; cancellation recovery for all download engines.

## Relevant external documentation

- yt-dlp documented `--download-archive`, `--split-chapters`, `--sub-langs`, `--concurrent-fragments`: https://github.com/yt-dlp/yt-dlp/blob/master/README.md
- Telegram Telethon documentation: https://docs.telethon.dev/
- Chrome extension MV3 worker lifecycle: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
