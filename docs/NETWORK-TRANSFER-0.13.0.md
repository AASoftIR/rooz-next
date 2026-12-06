# OmniGet 0.13.0 — Network & Transfer Studio

## Changes

### HTTP engine and performance
- Validate each partial response against its exact requested Content-Range and payload length. Strong ETag or Last-Modified validators protect ranged resume against changed remote objects; unvalidated partials are not reused.
- Save range progress only when it changes, flush the final checkpoint after workers finish, and abort the progress task if a worker panics. Header/body waits observe cancellation. Retry backoff is not necessarily immediately cancellable.
- Buffer single-stream writes (512 KiB), reduce database progress update frequency, count only new bytes in resumed average speed, and reject mismatched known file lengths before completion.
- Download Doctor includes a bounded, network-only speed lab using the selected HTTP proxy route. It compares 1/2/4/8 parallel ranges, each sampling 4 MiB (16 MiB requested payload maximum plus probe/headers), stopping at the first failed sample. Results do not automatically alter settings. This is a measurement tool, not a benchmark result or proof of superiority to IDM.

### Network Studio
- Paste individual share links, multiple lines, base64-encoded subscription contents or full Xray JSON. Import a text file using the file picker. Up to 256 KiB and 100 profiles per import; profile list is in memory, not a persistent subscription manager.
- Share parser supports common VLESS, VMess (legacy JSON and URI), Trojan, Shadowsocks, HTTP/SOCKS, and basic Hysteria2 links. Includes common RAW/TCP, WebSocket, gRPC, HTTPUpgrade, XHTTP, TLS and REALITY options, including nested XHTTP extra/FinalMask, ECH/certificate pinning and REALITY fields. The parser is not a universal implementation of third-party share formats; unsupported options may be rejected and not every combination has been exercised.
- Advanced full JSON preserves supplied outbounds and routing. A local installed Xray executable must support the selected protocols and configuration fields. Core start serializes operations and runs Xray configuration validation before replacing an existing process. The app exposes an app-local SOCKS listener on 127.0.0.1:10819; this is not a system-wide VPN. No automatic subscription URL fetch, TUN or sing-box YAML import. WireGuard/MASQUE and other advanced configurations require compatible full JSON and a compatible core. A successful configuration test/listener check is not proof of a working remote handshake. Trusted full JSON may deliberately route some traffic directly; this is not a system kill switch.
- Keep secrets out of exported screenshots and public bug reports. Configs are not deliberately saved in browser/localStorage; the running core requires a local restricted-permission config file. Existing route selection is preserved when stopping the core.

### Telegram Vault
- Document transfers use Telethon iter_download with aligned 512 KiB offsets; partial state binds account, peer, message, document identity and length. Retry resumes the aligned prefix, verifies final length, syncs and publishes without overwriting existing destinations. Changed identity invalidates the partial. Photo/unknown-size transfers still restart. New filenames include account/media identity, so older filenames are not automatically reused. Final publication uses hard links and needs a compatible filesystem; FAT-like filesystems may fail. This is not a cryptographic remote integrity proof or power-loss guarantee.
- Separate bot account view avoids requesting user-only authorization sessions from bot accounts. Bot Command Studio edits default-scope localized command menus through MTProto; it does not execute commands or implement all Bot API methods.
- Media Vault: caption/filename and size filters, eligible server-side media filters, older-page cursor, bounded 600-row gallery, selection byte count and a direct watcher action. Ignore stale account/chat media requests. Transfer summary includes active downloads, aggregate rate and completed bytes from the recent queue. Targeted queue refresh avoids resetting the gallery on incoming jobs. Existing responders, account management and permissions still apply.

## Usage
1. Update your existing repository from this source, keeping any reviewed lockfiles and local settings. Run the existing Arch CI and security workflow; Serv00 remains the publishing path.
2. Web / IDM → Download Doctor: paste a direct range-enabled file URL (at least 4 MiB), choose the route in Network Studio first, then run the speed sample. Compare settings using the same server/file, route, time window and repeated tests. For an IDM comparison, use the same machine/network, full-file size, repeated runs, CPU/RAM and file integrity checks. Do not compare sample speeds with full-file transfer speeds.
3. Proxy Core → Network Studio: install Xray separately, import trusted configs, select a profile, start the core, choose the download route. Test a real authorized transfer through that route. Re-import profiles after restarting the application if necessary.
4. Telegram → Media Vault: select account and chat; set filters and Load, select files and queue them. Use Load older media to continue. Watch new media starts from the current cursor. Accounts & bots → bot command menu allows default or localized commands; verify the result from the Telegram client. Retry a partially downloaded document with the same account and output location.

## Documentation used
- Telegram file downloads: https://core.telegram.org/api/files
- Telethon client API (iter_download): https://docs.telethon.dev/en/stable/modules/client.html
- Telegram MTProto bot commands: https://core.telegram.org/method/bots.setBotCommands and https://core.telegram.org/method/bots.getBotCommands
- Telegram user-only session list: https://core.telegram.org/method/account.getAuthorizations
- Bot API changelog: https://core.telegram.org/bots/api (separate API; not blanket coverage)
- Xray configuration: https://xtls.github.io/en/config/
- Xray share link proposal: https://github.com/XTLS/Xray-core/discussions/716

## Verification boundaries
See VALIDATION.txt. New importer tests execute the real TypeScript parser. Telegram resume tests exercise the actual worker helper with a simulated interrupted iterator and check exact recovered bytes, identity changes and unsafe paths. These are not live network tests. No native Rust compiler, Xray or Telethon runtime was available for live testing; production Vite bundle blocked by missing Vite. Native CI, cargo audit on the actual resolved lockfile, installed extension-to-desktop capture, live Telegram bot menus/downloads, actual Xray configs and comparative throughput benchmarks remain release gates. The 0.12.1 SQLite and Tauri compatibility fixes and unsuppressed security workflow remain in source. No repo visibility changes or commits were made.
