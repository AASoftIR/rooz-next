# OmniGet 0.10.0 — Engineering and feature handoff

## Architecture and scope

The existing 0.9.1 Rust/Tauri + SQLite WAL queue, multi-range HTTP engine,
yt-dlp job runner, Telethon worker, Playwright page laboratory, and paired
Firefox/Chromium MV3 extensions are preserved. This update adds targeted
entry-points and workspaces rather than a competing download engine.

### Source-aware downloads

`social::platform` accepts exact `instagram.com` post/reel/story URL shapes and
exact `x.com`/`twitter.com` status URL shapes. Hostname lookalikes are rejected.
`enqueue_url`, `enqueue_batch`, browser resource capture, and browser offer
resolution all route recognized social pages as `media`, not `http`. Generic
`yt-dlp` owns extraction and post-authentication; optional cookie source is a
reference to a local browser profile, not serialized cookie content. Social
posts can contain a carousel, so only this explicit target allows yt-dlp
playlist mode. YouTube still defaults to single-video mode as before.

`social_inspect` uses bounded, timed yt-dlp inspection (35 seconds, 30 entries)
and exposes title, creator, thumbnails, length, and detected entries.
The content script exposes the floating inline download control for social
status/reel links as well as direct media links, and sends those captures with
kind `video` to the desktop. Cross-post links have a thumbnail only when the
anchor itself advertises an image; a generic feed poster is never mislabeled
as each individual post's thumbnail.
yt-dlp is a changing external project: support for Instagram and Twitter/X
is conditional on website changes, current extractor version, public content,
available cookies, and site policy. Reels/stories may require login. Never
claim to bypass DRM or private content access.

### Desktop intelligence

The Insights workspace uses global all-time `get_dashboard` counters plus a
bounded recent window of up to 1,000 database jobs for 14-day transfer volume,
sample success rate, failures and engine mix. Days follow the desktop's local
timezone. Recommendations detect authentication errors, proxy failures,
rate-limits and queue backlogs; their actions lead to existing workspaces.
No cloud telemetry, no invented estimated performance benefits. A 220ms
coalescing window prevents one full UI redraw for each item in large batches.

### Telegram bots and automation

`telegram_login_bot` is separate from phone/code/2FA login. API ID/hash are
stored like existing accounts, but the BotFather token exists only in an RPC
request while authorizing Telethon. The worker authenticates with
`sign_in(bot_token=...)`, saves the local Telethon session and returns non-secret
identity metadata. Bot token is not stored or returned. Existing Telegram media
watchers, reply rules, chats and searches can be used subject to Telegram bot
permissions. The worker does not bypass privacy mode or fetch inaccessible
messages. Live BotFather testing was not possible in the sandbox.

### Optional Xray core, explicit proxy

`proxy_core.rs` starts a separately installed Xray executable with an imported
**full JSON config**, preserving its outbound, TLS/REALITY, transport, DNS and
routing fields. All supplied inbound listeners are replaced with one local
SOCKS inbound bound to `127.0.0.1:10819` (no UDP server). The imported JSON is
limited to 256 KiB; temporary config is written to a 0700 directory with 0600
file permissions and removed on stop. Process exits are detected, and stale
OmniGet-owned proxy settings are disabled on the next startup. The binary is
optional: on Arch install a maintained package of `xray-core` that exposes the
`xray` executable or supply it as a bundled resource.

The **Route OmniGet** toggle enables `socks5h://127.0.0.1:10819` in existing
HTTP, yt-dlp, Telegram, and page-lab proxy settings. Leaving it unchecked
starts a local core without changing downloader routing. Settings can instead
select an already-running v2rayN/SOCKS listener on port 10808 or direct mode.

Important constraints:

- Input must be Xray-compatible JSON with an `outbounds` array. VMess, VLESS,
  Trojan, Shadowsocks, etc. *share links* are **not** the same thing as a full
  Xray config; they need import/conversion by a trusted compatible tool.
- Specific protocols, transports, TLS features and plugin options depend on
  the installed Xray version. OmniGet does not claim universal protocol coverage.
- Imported routing rules referencing old inbound tags may need modification;
  matching rule context is the new `omniget-in` tag.
- Core configuration may contain secrets. Do not paste them into issue logs.
  The secure temporary file is not a system keychain; local malware/root can
  still read live secrets. Use a trusted Xray build.
- A local app shutdown terminates the child via a Drop guard. A hard OS kill may
  leave a child process; inspect `ps` if concerned and never expose SOCKS publicly.

## Tests and acceptance

Automated static checks, browser VM tests, browser transport/lifecycle tests,
HTTP fixture tests, Telegram safe-file tests, Arch bootstrap and Serv00 tests
passed locally. New test `tests/social-studio.test.mjs` runs in CI. Both
extensions have identical content scripts; popup rendering uses DOM nodes and
textContent (no unsafe dynamic innerHTML).

Native Rust/Cargo, full npm/TypeScript/Vite and real installed browser/Tauri
tests could **not** run in this scratch executor; do not advertise this as a
successful compiled release until GitHub Actions reports green and a manual
EndeavourOS smoke test verifies the features.
The two optional Playwright popup/content DOM scripts were attempted but the
executor's `/usr/bin/chromium` wrapper cannot find `/usr/lib/chromium/chromium`;
the browser-independent VM regressions did run and pass.

Suggested manual acceptance on an authorized system:

1. Run `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`,
   `cargo test --manifest-path src-tauri/Cargo.toml`, `npm install`, `npm run build`.
2. Install/reload the two unpacked extensions and pair to the running desktop.
   Open a permitted Instagram reel and an X post; confirm a thumbnail candidate
   and queue action, without a false native HTML download.
3. Inspect and queue one accessible post from each platform; test optional
   browser cookies and a multi-item carousel.
4. Test a non-secret Xray JSON on port 10819, verify `127.0.0.1` binding,
   download with route on/off, then Stop and confirm process/config cleanup.
5. Connect a test Telegram bot, send it a message in an accessible chat,
   check session persistence, a watcher and an explicit reply rule.
6. Trigger 100 queue additions and verify the interface stays responsive;
   verify Insights volumes against completed files and recommendations against
   known failure types. Check CI's Serv00 deployment separately.

## Next phases

Beyond this release: safe persisted RSS/feed watchers, incremental
machine-learned categorization from user history with opt-in privacy controls,
browser network HAR diagnostics, per-job proxy profiles (rather than global
proxy), keychain-backed account secrets, Telegram bot command routing and
permission dashboards, transport benchmarks against IDM under equal network
conditions, and signed release/update verification. These are roadmap items,
not implemented features of 0.10.0.
