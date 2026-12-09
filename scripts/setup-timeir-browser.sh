#!/usr/bin/env bash
set -euo pipefail
# Optional isolated browser automation; no persistent login or personal profile.
base="${XDG_DATA_HOME:-$HOME/.local/share}/rooz/timeir-browser"
if [[ "${1:-}" == --check ]]; then
  test -x /usr/bin/chromium
  "$base/bin/python" -c 'import playwright.sync_api; print("Time.ir browser fallback ready")'
  exit
fi
sudo pacman -S --needed python python-pip chromium
python -m venv "$base"
"$base/bin/python" -m pip install 'playwright>=1.50,<2'
echo 'Time.ir browser fallback installed. Enable it in Rooz settings.'
