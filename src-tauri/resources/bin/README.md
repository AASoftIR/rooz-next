# OmniGet bundled tool directory

This small, tracked file is intentional.

Tauri evaluates the `bundle.resources` glob `resources/bin/*` even for
`cargo test` and `cargo check`, before CI has downloaded or built the native
sidecars. An empty directory does **not** satisfy that glob in a clean checkout.
Using a visible, tracked README also avoids differences in how glob engines
treat hidden dotfiles such as `.gitkeep`.

The actual executable tools (`yt-dlp`, `telegram-worker`, `web-lab-worker`,
`deno`) are installed here later in the GitHub Actions job before the
production Tauri build. Never commit those generated binaries to this repo.

Do not delete this file unless the Tauri resource configuration and CI order
are updated together.
