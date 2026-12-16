#!/usr/bin/env bash
set -euo pipefail
trap 'rc=$?; chmod -R a+rX /delivery; chown -R "$HOST_UID:$HOST_GID" /delivery; exit "$rc"' EXIT
. /etc/os-release
test "$ID" = arch; test "$(uname -m)" = x86_64
printf 'Build userland: %s\n' "$PRETTY_NAME"
pacman -Syu --noconfirm --needed git ca-certificates curl wget file python nodejs npm rustup webkit2gtk-4.1 gtk3 libayatana-appindicator librsvg openssl xdotool patchelf fuse2 xdg-utils desktop-file-utils squashfs-tools ttf-dejavu webp-pixbuf-loader
install -d /usr/lib/gdk-pixbuf-2.0/2.10.0/loaders
gdk-pixbuf-query-loaders --update-cache
rustup default stable
rustc --version; node --version; python3 --version
pacman -Q > /delivery/logs/arch-packages.txt
npm install --no-save --no-package-lock --ignore-scripts typescript@5.8.3
npm run typecheck
npm run build:web
bash scripts/circleci/test.sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo install tauri-cli --version '^2.0.0' --locked
APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=1 cargo tauri build --bundles appimage
shopt -s nullglob
images=(src-tauri/target/release/bundle/appimage/*.AppImage)
test "${#images[@]}" -eq 1
bash scripts/verify-appimage.sh "${images[0]}"
cp "${images[0]}" /delivery/output/
cd /delivery/output
sha256sum *.AppImage > "$(basename "${images[0]}").sha256"
sha256sum -c *.sha256
