#!/usr/bin/env python3
from pathlib import Path
import runpy
import tomllib

ROOT = Path(__file__).resolve().parents[1]
check_lock = runpy.run_path(str(ROOT / 'scripts/check-sqlite-lock.py'))['check_lock']

def lock(*versions):
    return {'package': [{'name': 'libsqlite3-sys', 'version': v} for v in versions]}

for versions in [('0.30.1',), ('0.38.2',), ('0.39.1', '0.30.1'), (), ('0.39.0-alpha.1',)]:
    try:
        check_lock(lock(*versions))
    except ValueError:
        pass
    else:
        raise AssertionError(f'Accepted unsafe/missing version set {versions}')
for versions in [('0.39.0',), ('0.39.1',), ('0.40.0',)]:
    assert check_lock(lock(*versions)) == list(versions)
manifest = tomllib.loads((ROOT / 'src-tauri/Cargo.toml').read_text())
assert manifest['dependencies']['rusqlite'] == {'version': '=0.41.1', 'features': ['bundled']}
assert 'chrono' not in manifest['dependencies']
assert tuple(map(int, manifest['package']['rust-version'].split('.'))) >= (1, 89)
for source in (ROOT / 'src-tauri/src').rglob('*.rs'):
    assert 'use chrono::' not in source.read_text(), source
print('SQLite security regression PASS: vulnerable/mixed/missing/prerelease resolutions rejected, patched versions accepted, manifest and timestamp migration checked')
