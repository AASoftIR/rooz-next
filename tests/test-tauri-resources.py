#!/usr/bin/env python3
"""Reproduce missing-sidecar Tauri build-script failure in a clean checkout."""
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from tauri_resource_checks import missing_resource_globs

config = json.loads((ROOT / 'src-tauri/tauri.conf.json').read_text())
resources = config['bundle']['resources']
assert 'resources/bin/*' in resources, resources
assert not missing_resource_globs(ROOT / 'src-tauri', resources), 'tracked resource sentinel missing'

with tempfile.TemporaryDirectory() as tmp:
    tauri_dir = Path(tmp)
    resource_dir = tauri_dir / 'resources/bin'
    resource_dir.mkdir(parents=True)
    assert missing_resource_globs(tauri_dir, resources) == ['resources/bin/*']

    (resource_dir / '.gitkeep').touch()
    assert missing_resource_globs(tauri_dir, resources) == ['resources/bin/*'], 'preflight deliberately requires a non-hidden file'

    (resource_dir / 'README.md').write_text('Tracked placeholder for Tauri')
    assert missing_resource_globs(tauri_dir, resources) == [], 'tracked README must satisfy glob'

    (resource_dir / 'yt-dlp').touch()
    (resource_dir / 'README.md').unlink()
    assert missing_resource_globs(tauri_dir, resources) == [], 'generated sidecar should also satisfy glob'

print('Tauri resource glob regression PASS: empty fails, .gitkeep fails, tracked README passes, sidecar passes')
