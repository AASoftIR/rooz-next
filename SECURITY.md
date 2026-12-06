# Security policy

OmniGet is a local download manager with privileged filesystem, browser and account integrations. It is not a sandbox for hostile local processes, a DRM bypass tool, or a credential vault. Only download content you are authorized to access.

## Report a vulnerability

Please use GitHub's private vulnerability reporting (Security → Report a vulnerability) if enabled by the maintainer. Do not post live tokens, browser cookies, signed URLs, proxy configs, Telegram sessions, database files or exploitable private details in public issues. Include the version, affected component, reproducible steps using synthetic data, and expected versus actual behavior. If private reporting is not enabled, ask the maintainer for a private channel before sharing sensitive evidence.

## Trust model and safe defaults

- Browser bridge binds IPv4 loopback only. Initial pairing requires a desktop-approved 60-second, one-use window or manually copied token. Revoke access from the desktop. An unrelated extension or same-user local process could still race an open window; use manual pairing if this is a concern. Tokens are not a multi-user security boundary.
- Browser cookies are disabled by default; explicit capture cookie forwarding is optional. Authenticated jobs can retain credentials in local SQLite metadata. Discovery does not forward cookies. Cached URLs may still be sensitive.
- The app-data directory is owner-only on Unix. The local DB and sessions are **not encrypted at rest**. Do not share the application data directory, diagnostics with raw errors, or backups without review.
- Proxy profiles are user-provided executable configuration data; import only trusted Xray configs. Do not rely on Xray routing as a system-wide kill switch. Existing transfers may still use their original route, and browser thumbnails are not routed through the desktop download engine.
- Automatic archive extraction is disabled by default. Only enable it for trusted archives; extraction into existing directories is refused. It is not a complete malware or decompression-bomb defense.
- SHA-256 comparison is meaningful only against a trusted publisher's checksum. It does not prove that a file is safe.

## Before publishing

Run `python3 scripts/check-public-safety.py`, then `python3 scripts/check-public-safety.py --history` from a full checkout. The scanner is conservative and not exhaustive: it checks known patterns and filenames, not all possible secrets, archives, large files, or remote refs. Review GitHub secret scanning, push protection, dependency alerts, private reporting, and branch protection. Rotate any exposed credentials before changing visibility; removing a file in the latest commit does not remove it from history. Review tags, forks, releases, artifacts and issue attachments separately.

The separate security workflow audits npm, Cargo and Python dependencies and does not publish builds. The maintainer must review results and resolve findings. Tauri npm/Rust version pairs must be upgraded together. Serv00 and signing credentials belong in GitHub Actions secrets only; publish jobs run only on main/master outside PRs. Protect those branches and restrict secret access via a protected deployment environment if appropriate.

Before release, generate and review `package-lock.json` and `src-tauri/Cargo.lock` on a supported runner, commit them, and check locked installation. The build uses `npm ci` when a lockfile exists and `cargo test --locked` after generating a missing Rust lockfile. This source archive does not contain newly resolved lockfiles. Review and pin workflow action commit SHAs and verify downloaded sidecar checksums as an additional supply-chain hardening step.

## Rust dependency remediation (0.12.1)

See [SQLite security hotfix](docs/SQLITE-SECURITY-0.12.1.md) for the patched dependency floor, lockfile refresh commands, and remaining upstream GTK warnings. No RustSec advisories are suppressed.
