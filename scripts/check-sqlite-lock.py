#!/usr/bin/env python3
"""Reject a missing or known-vulnerable SQLite FFI resolution before building."""
import argparse
import re
import tomllib
from pathlib import Path

FLOOR = (0, 39, 0)  # RUSTSEC-2026-0459

def check_lock(data):
    packages = [p for p in data.get('package', []) if p.get('name') == 'libsqlite3-sys']
    if not packages:
        raise ValueError('Cargo.lock contains no libsqlite3-sys; inspect the dependency graph')
    for package in packages:
        version = package.get('version', '')
        if not re.fullmatch(r'\d+\.\d+\.\d+', version):
            raise ValueError(f'Unexpected libsqlite3-sys version: {version!r}')
        if tuple(map(int, version.split('.'))) < FLOOR:
            raise ValueError(f'libsqlite3-sys {version} is below the patched floor 0.39.0 (RUSTSEC-2026-0459)')
    return [p['version'] for p in packages]

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('lockfile', type=Path, nargs='?', default=Path(__file__).resolve().parents[1] / 'src-tauri/Cargo.lock')
    args = parser.parse_args()
    try:
        with args.lockfile.open('rb') as file:
            versions = check_lock(tomllib.load(file))
    except (OSError, ValueError) as exc:
        raise SystemExit(f'SQLite dependency check FAILED: {exc}') from exc
    print('SQLite dependency floor PASS:', ', '.join(versions))
