# OmniGet v0.6.2 — Rust E0382 bridge-ownership CI repair

## Failure reported by GitHub Actions

`cargo test --manifest-path src-tauri/Cargo.toml` fails while compiling the `omniget` crate with:

```text
error[E0382]: borrow of moved value: `bridge`
  --> src/bridge.rs
    .with_state(bridge)    // BridgeState moved into Axum router
    bridge.state....       // borrow after move
```

This is an application source-code ownership error, **not** a network, Arch mirror or browser-lab issue. The previously passing static/browser suites cannot prove Rust compiled.

## Code fix

`src-tauri/src/bridge.rs`: `Router::with_state` takes ownership of the supplied state. Since `BridgeState` already derives `Clone`, use:

```rust
// Axum takes ownership of its router state. Keep the original
// BridgeState for fallback-port persistence and lifecycle signals.
.with_state(bridge.clone());
```

The Axum router gets the clone; the original is retained to update `bridge_listening`, emit `browser-bridge-listening`, and persist the selected fallback port. No listener endpoint, token, or storage schema changes.

## CI and regression

- `scripts/check-project.py` fails preflight if `.with_state(bridge)` is reintroduced, and requires the clone pattern.
- GitHub Actions now runs `cargo fmt` and `cargo test` **before** the Python sidecar build and third-party runtime downloads.
- Negative control: temporarily reintroduced the broken Rust expression, and confirmed preflight fails with the intended E0382 diagnostic.
- Verified locally: static checks, 14 Bridge assertions, Chromium/Firefox lifecycle tests, browser lab HTTP/ZIP/range tests, Smart Browser smoke and Arch bootstrap tests. The workflow YAML parses.

## Not verified here

This environment does not have Rust/Cargo or the Linux Tauri native dependencies needed for an authoritative `cargo test`/`tauri build` run. The exact ownership violation is addressed, but a successful complete native build is **not claimed**. Watch the `Rust tests` step in GitHub Actions for any subsequent errors. The source archive also lacks `Cargo.lock`, so CI currently resolves permitted dependency versions on each run; committing a lockfile generated in a working Rust environment would make reproducibility stronger.

## Recommended application

If your repository already contains OmniGet 0.6.1, apply the three-file `OmniGet-v0.6.1-Rust-E0382-HOTFIX.zip` at repository root. Otherwise use the complete OmniGet 0.6.2 source archive. After pushing, run GitHub Actions again. Do not disable Rust warnings or tests to suppress an E0382 error.
