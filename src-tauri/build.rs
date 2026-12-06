fn main() {
    tauri_build::build();

    // A plain `cargo build --release` does not enable Tauri's production
    // custom protocol. That makes cfg(dev) true and causes the installed app
    // to navigate to build.devUrl (Vite on localhost:1420). Refuse to create
    // such a distributable binary. `tauri build` enables production mode and
    // embeds build.frontendDist, which is the only supported release path.
    let profile = std::env::var("PROFILE").unwrap_or_default();
    if profile == "release" && tauri_build::is_dev() {
        panic!(
            "OmniGet release was invoked in Tauri dev mode. Use `npm run tauri -- build --no-bundle`; do not use plain `cargo build --release`."
        );
    }
}
