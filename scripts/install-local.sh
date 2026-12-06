#!/usr/bin/env bash
set -euo pipefail
pkg="${1:-}"
if [[ -z "$pkg" ]]; then
  pkg=$(find . -maxdepth 2 -type f -name 'omniget-*.pkg.tar.zst' | head -n1 || true)
fi
if [[ -z "$pkg" || ! -f "$pkg" ]]; then
  echo "Usage: $0 path/to/omniget-*.pkg.tar.zst" >&2
  exit 2
fi
sudo pacman -U --needed "$pkg"
echo "Installed. Start OmniGet from your application launcher or run: omniget"
