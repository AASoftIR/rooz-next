# OmniGet 0.12.1 — SQLite security hotfix

## Changes

- RUSTSEC-2026-0459 / CVE-2026-119375: the 0.12.0 manifest used `rusqlite 0.32` with bundled SQLite, resolving `libsqlite3-sys 0.30.1` in the reported audit. Pin `rusqlite =0.41.1` (bundled), which requires `libsqlite3-sys ^0.39.0` and moves the dependency to the patched series. Keep bundled SQLite rather than rely on an unknown system version.
- Declare Rust 1.89 as the minimum required by the new rusqlite version; the full dependency graph may require a newer toolchain. Existing Arch/stable runner setup is retained.
- Replace all 27 direct Chrono UTC timestamp calls with a shared standard-library helper. Existing signed Unix seconds and schema stay unchanged. Add Rust unit tests for epoch semantics and a native SQLite version/read/write smoke test.
- Guard the resolved Cargo lockfile against missing, mixed, prerelease or below-floor SQLite versions. Both CI workflows run the guard; the security job still runs the complete cargo audit, with no advisory ignores. `cargo tree --locked` checks for stale lockfiles before audit. The Arch job now tests using a locked dependency graph after generating a lockfile only when absent.
- Update app and browser manifest versions to 0.12.1. Preserve Tauri pins, browser security model and Serv00 publishing.

## Install the patch

Overlay the hotfix files at the existing project root, or merge the full source. Do not delete your local application database or remove unrelated source files. Back up local changes first.

If `src-tauri/Cargo.lock` already exists, update it from the repository root:

```bash
cargo +stable update --manifest-path src-tauri/Cargo.toml -p rusqlite --precise 0.41.1
```

If the lockfile is absent, use:

```bash
cargo +stable generate-lockfile --manifest-path src-tauri/Cargo.toml
```

Then verify and audit:

```bash
python3 scripts/check-sqlite-lock.py
cargo +stable tree --locked --manifest-path src-tauri/Cargo.toml -i libsqlite3-sys
cargo +stable audit --file src-tauri/Cargo.lock
```

Install cargo-audit if needed (`cargo +stable install cargo-audit --locked`). On Arch with distro Rust and no rustup, omit `+stable` from Cargo invocations. If an npm lockfile exists, refresh the changed root package version using `npm install --package-lock-only --ignore-scripts` and review the diff. Commit the resolved lockfile(s) along with the source changes and run both workflows. Do not remove existing lockfiles merely to hide vulnerabilities. The supplied archive has no resolved Cargo.lock because the original archive lacked one and Cargo is unavailable here.

## Remaining warnings

- RUSTSEC-2026-0543: direct Chrono dependency removed. A transitive copy might still remain; inspect using `cargo tree --manifest-path src-tauri/Cargo.toml -i chrono` if flagged again.
- RUSTSEC-2024-0370 and RUSTSEC-2024-0429: old GTK3 / glib-macros chain used by Tauri's Linux stack. These warnings remain visible. Do not force an incompatible glib 0.20 into that graph. Track upstream Tauri/Wry/GTK support and review the actual inverse dependency paths. The posted audit marks these as warnings, not its blocking vulnerability.

## Verification

Passed locally: static project checks; source secret scan; all 9 Python regression scripts (including SQLite lock guard); all six Node regression scripts; Smart Browser smoke; TypeScript type checking; workflow YAML and shell syntax checks. The guard uses synthetic lockfile cases; it does not resolve the real graph. Native Cargo compilation, runtime SQLite version test, timestamp Rust tests and cargo audit remain unexecuted. GitHub returned a 404 for the connected repository; no remote changes or workflow runs were initiated. This is a source hotfix, not a verified clean security audit.

## References

- https://rustsec.org/advisories/RUSTSEC-2026-0459
- https://docs.rs/crate/rusqlite/0.41.1
- https://rustsec.org/advisories/RUSTSEC-2026-0543
- https://rustsec.org/advisories/RUSTSEC-2024-0370
- https://rustsec.org/advisories/RUSTSEC-2024-0429
