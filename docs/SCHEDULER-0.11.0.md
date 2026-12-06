# OmniGet 0.11.0 — Engineering and Release Report

## Performance diagnosis

| Before | Observed implementation issue | 0.11.0 implementation |
|---|---|---|
| Job progress | `Db.update_job()` fetched `SELECT *` and deserialized metadata before every 250ms update | Single parameterized SQLite UPDATE, preserving partial nullable-field semantics |
| Job events | Frontend `findIndex()` walked up to 800 cached jobs on each update | `Map<jobId,index>` rebuilt on cache refresh/insertion |
| Queue rendering | Up to 800 rows were rendered and rebound on every filter keystroke | Initial 120 rows, explicit progressive loading, 130ms debounced search |
| Scheduler | Memory-channel FIFO, global slots frozen at startup, no host fairness, stored priority ignored | SQLite-backed priority selection and live adjustable global/per-host limits |
| Browser scan | 2,200 links read synchronously; OpenGraph image re-queried per discovered resource | 360 first-pass links; 160-node incremental slices; 2.5s preview cache; direct field comparisons |

These changes reduce unnecessary CPU, DOM and database work. They do **not** constitute measured throughput or FPS improvements; those require a running desktop application and representative workloads.

## Major feature 1 — Smart Scheduler

- Each newly available slot is filled from persisted queued jobs ordered by `(priority DESC, created_at ASC, rowid ASC)`.
- The scheduler counts active downloads by hostname; Telegram jobs are counted by account.
- The global jobs limit (1–16) and per-host limit (1–8, default 2) are consulted on every scheduling pass. Existing running jobs are not forcibly cancelled when a limit is lowered.
- Four priority levels: Urgent (2), High (1), Normal (0), Low (-1). Only queued, paused or failed jobs can change priority; running jobs remain untouched.
- One startup wake replaces the old 10,000-message queue replay. Completion immediately wakes the scheduler; periodic checks protect against lost wake-ups.
- The `auto_start_queue` flag still controls whether previous queued downloads automatically restart on app launch.

## Major feature 2 — Live Queue Command Center

- Aggregate transfer speed and running/waiting counts update without rebuilding the queue.
- Users can select several queue rows and change their priorities in one command.
- Queue searches are debounced and show results in batches of 120, keeping the scroll manageable on large histories.
- New priority badges use semantic but restrained colors and respect the existing responsive theme.

## Major feature 3 — Portable History Reports

- CSV/JSON through a native Save dialog, with at most 50,000 completed/failed/cancelled records.
- Fields: kind, status, title, hostname, bytes downloaded, total bytes, priority, creation and completion timestamps, broad failure category.
- No raw source URLs with signed tokens, sensitive headers, cookies, absolute output paths or detailed authentication failures are exported.
- CSV cells that might be interpreted as spreadsheet formulas are prefixed safely; quotes/commas are escaped.

## Browser Media Lens: responsive discovery

Large pages can contain tens of thousands of navigation links. The initial page scan handles player metadata immediately and only the first 360 candidate link nodes synchronously, then processes up to 160 nodes per scheduled slice. A later scan still collects links beyond index 3000, proven by the updated Node VM regression tests. JPEG thumbnail capture is limited to readable same-origin video frames and never bypasses DRM/cross-origin restrictions.

## Validation and remaining risks

- Pass: `python3 scripts/check-project.py`
- Pass: `python3 tests/test-scheduler-performance.py` (actual SQL executed against in-memory SQLite, nullable-field transitions, strict FIFO priority)
- Pass: `node tests/media-intelligence.test.mjs` (both browser implementations, bounded initial link scans, deep links, thumbnails)
- Pass: previously shipped Social Studio, browser bridge/lifecycle, UI, Telegram, Tauri version and Serv00 publication checks.
- **Not verified here:** native `cargo test`, Tauri package build, actual webview rendering, real HTTP speed benchmarks and live authenticated third-party accounts. These must be tested in Arch CI and then on EndeavourOS/X11.
- **Scheduler limitation:** pending jobs are inspected in bounded 1024-row batches. For extremely large single-host backlogs, unrelated hosts beyond that window may wait for the next eligible batch. A future implementation can index normalized origins to guarantee fairness beyond this scale.
- **Report limitation:** exports include the newest 50,000 job records and only terminal states. CSV is intended for spreadsheets and external analysis, not a lossless application backup.

## Recommended acceptance on EndeavourOS/Arch

1. Commit the full source, run `.github/workflows/build-arch.yml`, and confirm the Tauri binary and Serv00 upload succeed.
2. Queue 20 files from two different domains, set per-host limit to 1 and global limit to 3, and verify both domains make progress without an HTTP 429 burst.
3. While downloads run, raise and lower global concurrency in Settings and confirm the current jobs complete normally.
4. Filter a queue of several hundred records; confirm first 120 rows load quickly and More loads progressive batches. Note that the current desktop cache initially loads only 800 jobs; full-history reporting goes through the dedicated export command.
5. Save CSV/JSON history and confirm it contains no credentials, full signed URLs or local paths.
6. Test Firefox and Chromium on media-rich pages with 5,000+ links; compare page responsiveness and detected resources.
