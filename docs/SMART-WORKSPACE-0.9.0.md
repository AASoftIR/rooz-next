# OmniGet 0.9.0 — Smart Workspace and Browser Intelligence

## Scope and architectural baseline

This increment is based on the supplied OmniGet 0.8.0 full source archive. The original Tauri 2/Rust/SQLite desktop backend, HTTP range engine, yt-dlp integration, Telethon worker, browser pairing API and extension manifests remain in place. A redesigned UI must not create the impression that a network-dependent downloader is operational when the engine or bridge has not been tested.

## Implemented changes

### Desktop Smart Workspace

1. **Smart Queue Control**: failure-count and paused-count indicators, contextual guidance for 429, authentication, proxy, stall and generic errors, with explicit controls for retrying all failed jobs, resuming all paused jobs, and opening Download Doctor. The actual batch action delegates to existing `batch_job_action` and refreshes persisted job state afterwards.
2. **Command Center 2.0**: queryable workspace navigation, browser tools, queue recovery, theme/focus toggles and the ten most recent active/problem jobs. Arrow-key, Enter and Escape handling; visible command descriptions; URL routing for HTTP(S) clipboard input. The shortcut remains Ctrl/⌘ K and the command center is also discoverable in the top bar.
3. **Smart multi-URL paste**: 2–100 newline-separated HTTP(S) URLs staged in Quick Batch for review, with previous drafts preserved. No surprise mass download occurs on paste.
4. **Library open/reveal fix**: previous UI queried `state.jobs.find(j => j.id === libraryItem.id)`. The `LibraryItem.id` is an index-row ID, not a queue-job ID; historical files therefore had nonfunctional buttons. New handlers resolve the indexed `path` directly from a map of visible Library items. Missing file actions are disabled. In-flight searches are guarded against stale responses.
5. **Safe hostname routing**: global URL routing uses `new URL(...).hostname` rather than an unanchored regexp that could mistake `https://other.example/?url=youtube.com/...` for a YouTube URL. Non-HTTP(S) links are rejected early with a visible message.

### Media Lens Intelligence — Chromium and Firefox

1. **Website filter**: dynamically enumerates source hostnames, retains the chosen host on incremental discoveries, and gracefully resets when no candidates remain from that host.
2. **Preview-only mode**: restricts results to candidates with available thumbnails; thumbnails are still network/publisher-provided or bounded locally captured JPEG previews, not remote AI requests.
3. **Source evidence badges**: show HTML5 player, network, structured metadata, page link and YouTube page origins when known.
4. **Source sorting**: alongside best signal, size and filename sort.
5. **Smart selection**: selects up to 20 visible video/audio/manifest candidates for the existing bounded batch action.
6. **M3U playlist copy**: creates a plain-text playlist from up to 100 selected video/audio/stream candidates. Titles are cleaned of control characters. Authenticated URLs may still require cookies or a compatible media player.
7. **VideoObject / AudioObject discovery**: schema.org metadata now contributes media URL, title, poster and ISO 8601 duration; Open Graph video URLs can be detected even without known filename extensions; common lazy player attributes `data-video-src`, `data-hls` and `data-manifest` are scanned.
8. **Large-page throughput protection**: players and metadata receive priority; the first 2,200 links are scanned synchronously, and the next links are processed in 160-node chunks on a 30ms timer (hard cap 15,000). Superseded scans cancel outstanding chunks. This reduces synchronous scanning cost and covers deep-page links that version 0.8 stopped discovering past element 3,000. It is an architectural responsiveness improvement, **not** a measured benchmark.
9. **Thumbnail fallback**: when an image fails to load the media-kind glyph is restored, avoiding blank cards.

## Security and privacy

- Extension popup rendering uses `textContent` and DOM element construction; no page-supplied values are passed into dynamic `innerHTML`.
- Source hostnames and title text originate from the currently open browser tab. Playlists are copied **only** in response to an explicit button click.
- Browser credentials and cookies are not included in stored discovery rows or the new controls; authenticated capture continues through the existing local bridge.
- Media detection does not decrypt DRM, bypass subscription access restrictions, fetch protected video pixels, or guarantee discovery on every site.
- URL routing accepts only HTTP(S) URLs; user input is treated as data and escaped in the desktop command interface.

## Validation performed here

| Check | Outcome |
| --- | --- |
| `python3 scripts/check-project.py` | Pass: 43 source files, 49 frontend commands, 38 product invariants |
| `node tests/design-ui.test.mjs` | Pass: original theme, accessibility, parity and UI invariants |
| `node tests/browser-bridge.test.mjs` | Pass: 14 bridge regressions |
| `node tests/browser-lifecycle.test.mjs` | Pass: 130 cached items and lifecycle recovery for each browser |
| `node tests/media-intelligence.test.mjs` | Pass: JSON-LD video, extensionless endpoints, lazy HLS, Open Graph and deep DOM scans for each browser |
| `python3 tests/test-browser-lab.py` | Pass: all synthetic HTTP fixtures, including ZIP/HEAD/ranges |
| `python3 tests/test-tauri-resources.py` | Pass |
| `python3 tests/test-telegram-safety.py` | Pass |
| `node --experimental-strip-types --check src/main.ts` | Pass: TypeScript syntax parse, **not** a typecheck |
| `node --check extensions/{chromium,firefox}/{content,popup}.js` | Pass |

### Not verified — do not call this a native production release yet

- This runtime lacks npm, TypeScript compiler, Cargo and Rust toolchain. Therefore `npm run check`, `npm run build`, `cargo check`, and Tauri packaging **could not be run**.
- Headless Chromium's launch failed in this environment at the process socket boundary (`Operation not permitted`), preventing `scripts/test-popup-dom.py` and `scripts/test-content-dom.py`. This is an infrastructure block; it must not be counted as a passing UI test.
- A real installed Chromium/Firefox extension was not paired to a compiled OmniGet desktop app. YouTube and Telegram were not exercised against real authenticated accounts. The HTTP engine was not speed-benchmarked.

## Release acceptance checklist

1. On an Arch/EndeavourOS runner, run `npm ci` or the project's approved install, `npm run check`, `npm run build`, `cargo fmt --check`, `cargo check --manifest-path src-tauri/Cargo.toml`, then the complete `.github/workflows/build-arch.yml` workflow.
2. Run `python3 scripts/test-popup-dom.py` and `python3 scripts/test-content-dom.py` in an environment where the browser can launch, and verify Firefox `web-ext lint --warnings-as-errors`.
3. Test a large local HTTP Range fixture, pause/resume/retry and Library open/reveal with a completed item no longer in the recent queue cache.
4. Load both unpacked extensions. Open a video page, confirm the inline control, thumbnail, source badge, website filter, media selection, M3U copy, and real Desktop capture while OmniGet is running.
5. Confirm a signed-in YouTube video and a Telegram account download using accounts the tester is authorized to access. Never paste cookies or API secrets into public bug reports.

## Next engineering milestones

1. **Native integration harness**: in CI boot a real compiled Tauri bridge, install each extension into an automation-enabled browser and assert the complete capture-to-file lifecycle.
2. **Download throughput lab**: deterministic local ranged and throttled servers, compare connection counts/mirroring, measure CPU/RAM and retry success before changing HTTP concurrency defaults.
3. **Structured media pipeline**: persist thumbnails and source confidence to the Rust DB so Desktop Media Radar can show the same rich cards as the extension. Retain strict URL- and size-limits.
4. **Telegram resilience**: resumable chunk checkpoints, export/import per-account settings and user-visible auth/session health; require real Telegram integration tests.
5. **YouTube bulk studio**: explicit format capability inspection, subtitle preview, playlist diff and deduplicating download archives; exercise actual yt-dlp versions in CI.
6. **Accessibility and browser compatibility**: keyboard navigation and screenreader audits across both Firefox and Chromium, including popups at their constrained viewport sizes.
