# OmniGet 0.14.1 — Telegram Search Recovery

## Baseline and scope
Built from the delivered v0.14.0 source archive. This is a focused repair of the two chat pickers (Chats and Media Vault), global message search, and paid-post inspection. It preserves the existing downloader, Network Studio, Tauri version pins, SQLite security checks and Serv00 workflow. It does not include an undelivered broader network rewrite.

## Root causes in the previous code
- A filtered dialog request scanned up to `limit * 8` raw dialogs (800 with the desktop's 100-result request) before a single response; the backend imposed a maximum 1,500 scan and the Media Vault independently sliced its result to 80 rows. No continuation was wired to these two desktop pickers.
- Global search requested 120 results and called `get_chat()` for each result, potentially causing extra network round trips; its UI had no next page and defaulted to Saved Messages.
- A failing RPC could leave a blank-looking list; its original timeout was 120 seconds. Account switching did not protect all asynchronous search paths.
- Opening a conversation could perform additional per-message sender fetches. Media listing scanned up to 480 raw messages per normal UI request.

These are concrete source weaknesses, not a measured reproduction of the user's real account/network freeze.

## Changes
- `catalog_page` uses one incremental Telethon dialog iterator per account, with 60 rows per desktop request and no fixed total dialog cap. Default folder selection includes ordinary and archived dialogs. No query is sent for each keystroke; the two chat pickers share the in-memory catalog, matching title, username (including @), or numeric ID. Filters: all, people, groups, channels, archived, unread. Load all, next page, refresh, stop after current page, and progressively show more loaded rows. The UI updates the catalog subtree, not the complete desktop view, and yields between network pages.
- `search_page` uses a paged server-side search (40 rows per UI request) with cached peer information. It defaults to all accessible chats and keeps Saved Messages as an option. Bot accounts search only their bounded live inbox; no user-only history request is sent. The global search is not an exhaustive export of all messages; results depend on Telegram's server index and permissions.
- Scan IDs and account checks prevent stale responses from overwriting a different account. The worker remembers the last returned page for reply-loss replay, and rejects stale/out-of-order offsets. Each page collection has a 20-second deadline; the Rust bridge has a 35-second request deadline for catalog/search/media pages. On an error or expired iterator, the already displayed rows stay visible and Refresh restarts the scan. Stop prevents subsequent page requests, not immediate cancellation of the in-flight page. A catalog is a running-session snapshot, not a permanent synchronized database. It can enumerate dialogs returned by Telegram, not arbitrary contacts without dialog history, deleted chats, or inaccessible channels.
- Chat opening uses cached sender information; missing names can display blank rather than forcing network lookup. Media browsing scans at most 200 raw messages per request and exposes failure status. Load older media can continue through sparse results. The existing 600-item media-gallery window and separate full archive mode remain.
- Paid results show accessible and locked attachment counts. Inspect paid post opens the single-message archive mode, enumerating actual media returned to the authenticated account. Existing archive queue carries the attachment index and expected media identity; locked/protected rows remain disabled and are checked again at download time. No payment is initiated, and no payment/protection bypass exists. Unlock through Telegram first, then rescan.
- Telegram rejects an HTTPS proxy scheme rather than incorrectly treating it as a plaintext HTTP CONNECT proxy. Use a supported SOCKS endpoint such as the existing Xray integration. Existing network route selection remains unchanged.

## Verification
- Actual Python worker functions tested with mocked TL types: 1,805 dialogs in one incremental iterator, final archived row, lost-reply replay, refresh/stale cursor, 85 global results without per-result get_chat, bot search and Saved Messages rejection, paid single-post inventory, previous archive/stories/automation and resume checks.
- Actual TypeScript compiled and rendered in headless Chromium against mocked Tauri RPC: both catalog screens, deep match, display beyond 80, username and archive filtering, explicit error, stop after current page, default all-chat global search, next page, paid inspector, prior archive and responder/YouTube controls. No page errors observed.
- All 11 Python regression scripts and seven Node regression scripts passed; TypeScript check, static project checks (56 files, 61 commands, 43 invariants), source credential-pattern scanner, browser content/popup rendered checks, and Smart Browser smoke test passed.
- Real Telethon is not installed in this environment. Existing Arch CI invokes the expanded `test-telegram-operations.py --require-telethon` using its installed schema. Cargo and a native compiled desktop are unavailable. No real Telegram login, network speed measurement, or native integration was performed. No assertion that the user-reported freeze is fully resolved on their hardware until tested there.

## Acceptance on the real account
1. Replace source with v0.14.1, push and run Arch and security CI. Preserve existing local account/session data; do not delete sessions to troubleshoot.
2. Start OmniGet, choose Telegram account, go to Media Vault or Chats, click Search / load all with an empty query. Verify the dialog count grows with each page, and stop/continue works.
3. Search for an old archived chat, username and numeric ID. Use the Archived filter and Show more loaded chats. Verify that network failures display an error rather than an unexplained empty list.
4. Global search: choose All chats, enter a phrase, use Next results page. Test Saved Messages separately. For a bot, use its current live inbox only.
5. Inspect a paid post that has legitimately been unlocked, verify accessible attachments are selectable, and confirm locked previews remain unavailable. No Stars payment is made by OmniGet.
6. If the catalog still fails, record the exact status error, whether the account is a bot or user, and the proxy mode. Do not share credentials, sessions, or private messages.
