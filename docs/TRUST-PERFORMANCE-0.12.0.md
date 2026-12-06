# OmniGet 0.12.0 — Trust & Performance Edition

## Scope

Upgraded the supplied v0.11.0 source, keeping the Tauri dependency pins, existing scheduler, HTTP/Telegram/media engines, social studio, Xray manager and Serv00 publishing. No repository visibility, remote files or account settings were changed.

## Implemented changes

| Area | Implementation |
|---|---|
| Browser authorization | Closed-by-default /pair endpoint, desktop-approved one-use 60-second window, manual token setup, revocation, first-upgrade token rotation, extension-origin CORS restriction, authenticated status via POST body instead of URL |
| Browser network safety | Numeric loopback endpoint validation, no redirects or ambient browser credentials on bridge requests, deadlines for fetch/JSON, single-flight pairing, no replay of uncertain capture mutations, no existing token sent to other candidate ports |
| Discovery privacy | Cookies off by default for explicit captures, no cookies in passive discovery, session-only recovery cache with forget/remember controls, removal of legacy persistent cache; bound 12 tabs × 160 candidates, bounded retry maps, bounded requests (2 MiB bridge limit), reject invalid URLs and failed/non-GET network candidates |
| Database | Owner-only SQLite file permissions on Unix; periodic discovery pruning (seven days/about 5,000 items), release DB lock before Library filesystem existence checks |
| Library integrity | Verify and copy SHA-256 for completed files, optional trusted expected digest, mismatch indication, regular-file validation and basic file-change detection; run hashing off the async executor |
| Desktop privacy | Opt-in persistent input drafts, clear saved drafts and desktop Media Radar history; browser approval and revoke actions |
| Queue | Status/engine lenses, Quiet/Balanced/Performance transfer presets, per-animation-frame coalescing of job row updates, avoid repeated filter rebuilds when progress alone changes |
| Routing | Correct Instagram/X browser captures to media extraction; selected proxy remains selected when core is stopped or unavailable, explicit direct routing for HTTP and yt-dlp, reject invalid proxy configurations; Telegram and web-lab proxy preflight |
| Archive safety | Refuse automatic extraction to existing destination directory; this does not cover every archive attack |
| CI/public readiness | Separate read-only security workflow, dependency audits for npm/Cargo/Python, Dependabot, source/history scanner, restricted Serv00/signing to trusted main/master non-PR runs, disable checkout credential persistence, lockfile-aware installation; no GitHub Artifact quota dependency |
| TypeScript | Correct missing save-dialog ambient declaration, harden status class rendering and URL input validation |

The browser scripts remain aligned across Chromium and Firefox. Settings defaults intentionally favor privacy and explicit network routing. Re-pair each browser after upgrading; use the correct desktop bridge port when entering a manual token. If an existing proxy is selected, start it or explicitly switch to direct mode. No claim of throughput acceleration without measurements.

## Verification actually performed

- `python scripts/check-project.py`: PASS, 55 files, 60 frontend commands, 43 product invariants.
- `python scripts/check-public-safety.py`: PASS on this source tree, no matching secret patterns or sensitive filenames. Synthetic Git history test found a deleted dummy token in an older commit while the current tree was clean.
- `python tests/test-public-safety.py`: PASS, credential patterns, sensitive paths, production SQLite retention SQL, pairing/release and UI source guards.
- `node tests/browser-security.test.mjs`: PASS, both variants, remote endpoints, redirect policy, single-flight pairing, cookie opt-in, bounded cache, network filtering, uncertain capture without duplicate retry, purge.
- All existing Python and Node regression suites: PASS (scheduler SQL/priority/fairness, bridge 14 assertions, 130-resource lifecycle recovery, design, media intelligence, social studio, browser lab HTTP/HEAD/206/416, Telegram safety, Smart Browser, Arch bootstrap, Tauri resources/version alignment, Serv00 publishing).
- `npm run check`: PASS with the available global TypeScript compiler. JS syntax, workflow YAML parsing and PHP upload receiver syntax: PASS.
- `python scripts/test-content-dom.py` and `python scripts/test-popup-dom.py`: PASS using Chromium-rendered DOM for both scripts. These are not installed Firefox/MV3 integration tests.
- Rust unit tests for pairing-origin validation and checksum handling were added, but not executed: Cargo/Rust absent.
- `npm run build`: TypeScript stage passed; Vite unavailable. No production frontend bundle, native binary or real release produced. `web-ext lint`, external dependency audits, live account/stream/VPN tests, and network/disk performance benchmarks were not run.

## Public-release blockers and residual security risks

1. Review the actual full Git history, remote refs, tags, forks, releases, artifacts, issues and attachments before changing visibility. Source-only scanner results do not prove no secret exposure. Rotate any leaked credentials. The scanner is pattern-based, skips large/binary data and does not audit external artifacts.
2. Complete npm/Cargo/Python audits, review and commit resolved lockfiles, run native build and Firefox lint in CI. Action tags and downloaded tools still need full SHA/checksum pinning for stronger supply-chain assurance. Do not publish based on unreviewed audit results.
3. Enable appropriate GitHub branch protection, private vulnerability reporting, secret scanning/push protection, and deployment restrictions. Keep Serv00 and Mozilla signing credentials outside the repository.
4. Pairing is not strong local-process identity: another extension or local process could race an approved window. Originless requests inside the window are permitted for browser compatibility. Prefer manual pairing when needed. No per-client token scope or OS-native messaging identity is implemented.
5. The database, Telegram sessions, authenticated metadata and proxy configurations are not encrypted at rest. Cookie opt-in is not a credential vault. Signed URLs and error messages may remain in local state. Review diagnostics/backups before sharing.
6. Explicit routing is not a system-wide kill switch. Xray routing is user-defined; active downloads may retain their original route; extension/browser previews may make independent network requests. No unsupported-protocol conversion was added.
7. Checksums verify integrity against an independently trusted reference, not malware safety. Archive extraction needs additional decompression quotas and security review. Download throughput and latency require benchmarks on real hardware, not guesses.

## Installation and acceptance

Extract the complete source, merge with your repo, review the diff, run the public safety scan on a full checkout, then push to a private test branch or CI environment. Keep the repository private until findings are addressed. CI now runs source checks and a separate dependency/security workflow. Verify the native Arch build, install desktop and new extension together, approve pairing from Web / IDM, then test browser lab, actual file download, checksum matching and mismatch, queue filters and transfer profiles, clear-history/forget controls, proxy failure without silent direct routing and explicit direct mode. Verify authenticated media only on authorized accounts. Release remains a source candidate until these checks succeed.
