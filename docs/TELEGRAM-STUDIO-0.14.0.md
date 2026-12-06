# OmniGet 0.14.0 — Telegram Studio & Automation Reliability

Built on the actual 0.13.0 Network & Transfer source. The existing HTTP engine, proxy importer, browser extension security, Tauri dependency alignment, SQLite security gate and Serv00 publication remain in place.

## Telegram workflows

- Telegram Downloads → Chat archive & stories: choose an account and enter an accessible username, public profile URL, known peer ID, or `me`. Alternatively select a chat and open Archive this chat.
- Scan a page or collect additional pages. Select the media types and individual rows, choose a destination and queue selected media. Queue full collection processes successive pages in bounded batches, with confirmation, duplicate skipping by default and a stop action. Failed scans stop rather than spin. Review batches are capped at 2,000 assets/50 pages; the streaming full-collection path does not require retaining all results. The dialog cursor is not durable across application restarts.
- Active and pinned stories use the account's authorized Telegram view. Stories may expire, be deleted or change access before transfer. Bots do not have arbitrary chat history or profile story access.
- Paid posts: archive inspection distinguishes MessageExtendedMedia (actual accessible media) from MessageExtendedMediaPreview (locked preview). Multiple unlocked assets in one post retain distinct indexes and media IDs; IDs are strings to avoid JS 64-bit precision loss. Actual media is resolved again at download time and mismatched identities, locked, restricted and protected media are rejected. Locked previews include the Stars price in the inventory, not the actual file. No purchase, payment bypass, or preview-as-full-file behavior. Unlock through Telegram and rescan if appropriate.
- Only accessible downloadable photos/documents and supported media types are included; this is not a complete export of text, polls, contacts, calls, deleted messages or secret chats. Album/paid attachment handling is not a guarantee of every Telegram media type.
- Copy inventory JSON for reviewed items; no message bodies. Source identifiers and filenames can still be sensitive. Existing download jobs can be skipped (not a content-hash deduplicator).

## Auto-responder and watcher repair

Previous scan errors were discarded, cursors could advance before send success, and only one match per chat could survive the Rust processing path. The new worker returns per-chat errors, selects new incoming messages in chronological order, and acknowledges processing only after the send and optional enqueue succeed. Subsequent messages remain eligible. Stable MTProto random IDs reduce duplicate send risk if a reply is retried after an uncertain result; this is not a formal exactly-once guarantee. Skip outgoing, bot-originated, service and older messages. A creation-time baseline avoids replying to pre-existing history. Regex matching has bounded pattern length and a timeout. Templates expand once.

Automation UI supports editable rules, dry-run previews without sending, Check now, last-check status and a bounded session activity log. Watchers that do not auto-start create paused jobs atomically. Responders, watchers and schedules use independent loops; a slow scan no longer stalls all three. Metadata RPCs have a 120-second timeout; the previous one-hour media RPC limit is retained.

Bot accounts use a bounded live incoming-update cache (up to 1,000 messages/account), not user-only history calls. The bot must be connected while OmniGet runs, have appropriate permissions and receive the update; history before connection and missed updates are not guaranteed. Cached chat/media browsing and watchers work within this scope. Account removal disconnects the local cached client; it is not remote Telegram session revocation. Activity logs and live inboxes are session-local. Flood waits, deleted messages, permission changes, and simultaneous rule edits may still affect execution; live account testing is required.

## YouTube Studio

New optional output controls: explicit start/end clip in seconds, merged container (MP4/MKV/WebM), subtitle conversion (SRT/VTT/ASS), separate thumbnail, cleaned yt-dlp metadata JSON. Fixed selection of video-only entries when results also contain playlists. Clip requests exclude archive skipping and chapter splitting; validation occurs in frontend and backend. FFmpeg is required for relevant conversions and clips. Format compatibility and keyframe accuracy depend on actual media, FFmpeg and yt-dlp. Metadata files may contain sensitive source URLs; do not publish them without review.

## Verification

- TypeScript typecheck, static checks (56 files, 61 commands, 43 invariants), Python compile, source credential-pattern scan.
- All 11 Python regression suites and seven JavaScript suites; smoke web lab. The new Telegram operations suite exercises the actual worker functions with simulated TL objects and clients: archive paging, paid previews vs unlocked assets, protected media rejection, 64-bit identity, stories, send failure/retry, bot event handling, safe regex and account cleanup.
- Chromium-rendered desktop UI with mocked Tauri RPC: full archive paging and queue, locked/protected row disabling, escaped malicious filename, story item, stopping on failed scan, no-send rule preview, YouTube option serialization. Both extension content and popup DOM tests also passed in Chromium-rendered fixtures (not installed Firefox).
- Arch CI now runs the worker operations suite with real installed Telethon schema (`--require-telethon`) before packaging the sidecar. The current environment did not have Telethon or a usable package download source; those actual schema tests were not run here.
- NOT RUN: Cargo/Rust native compilation and tests, cargo audit, actual installed Telethon and authenticated Telegram accounts, live YouTube/FFmpeg output, full native Tauri desktop integration, production Vite bundle (dependency unavailable), download-speed comparison. No claims that all app features are bug-free or 100% verified. No actual account action or purchase was performed.

## Acceptance checks on Arch

1. Replace source, run normal CI including the real-Telethon operations regression and dependency audits. Preserve Serv00 Secrets and existing private application data. Do not make repo public solely on the basis of these local tests.
2. Test a user account with a fresh test chat: create rule, dry run, send one new matching incoming message from a second authorized account, check activity, try a nonmatch, disconnect/reconnect and test retry. Use narrowly scoped rules and avoid unsolicited messages. Test a bot in a chat where it receives messages, not historical data. Test watcher auto-start off (job should remain paused).
3. Scan an accessible chat with ordinary files, an unlocked paid album, a locked preview, and protected content. Queue selected/full accessible media, verify no locked/protected rows are queued. Verify all actual asset identities and file bytes; test a story before and after expiry.
4. Test YouTube options on authorized media, including clip duration, subtitle conversion, thumbnail, metadata, output container and playlist selection.

Official reference documentation: https://core.telegram.org/api/paid-media ; https://core.telegram.org/api/stories ; https://core.telegram.org/method/messages.getHistory ; https://docs.telethon.dev/ ; https://github.com/yt-dlp/yt-dlp#usage-and-options
