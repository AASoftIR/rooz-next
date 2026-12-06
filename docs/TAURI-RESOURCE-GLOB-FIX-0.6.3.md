# OmniGet 0.6.3 — Tauri missing resources/bin/* during cargo test

## Failure observed

GitHub Actions stopped on `cargo test --manifest-path src-tauri/Cargo.toml`
with `glob pattern resources/bin/* path not found or didn't match any files`.

## Root cause

`src-tauri/tauri.conf.json` requires `bundle.resources: ["resources/bin/*"]`.
The CI workflow intentionally runs Rust tests *before* PyInstaller and downloads
of `yt-dlp` and `deno`. The source repo previously had no non-hidden file
under `src-tauri/resources/bin/`, so Tauri's build script failed before Rust
code could compile. A directory alone does not match the wildcard, and a
visible tracked file is more portable than relying on hidden `.gitkeep`.

## Fix

1. Add and commit `src-tauri/resources/bin/README.md`. It is a safe, small
   resource sentinel; it is not treated as an executable.
2. Keep the existing production resource wildcard; later CI stages populate
   the same folder with the real executables before `tauri build`.
3. Run `scripts/check-project.py` and `tests/test-tauri-resources.py` during
   the cheap, pre-Cargo CI stage. Any missing glob now fails immediately.
4. Ignore generated sidecars `yt-dlp`, `telegram-worker`, `web-lab-worker`
   and `deno` so the Git repository remains source-only.

## Validation

The resource regression suite covers empty directory (fail), hidden-only
`.gitkeep` (fail), tracked README (pass), and generated binary (pass). The
existing frontend/extension-related regression suites were run successfully.

**Limit**: This environment has no Cargo/Rust toolchain, so this change has
not been confirmed by a full native Tauri compile. It specifically addresses
the confirmed resource glob error; a later compiler error remains possible.

## Apply to 0.6.2 without a version change

Use the separate hotfix archive, unpack into the repository root, then commit
all its file changes including the formerly nonexistent resource directory.
Do not remove `src-tauri/resources/bin/README.md`.
