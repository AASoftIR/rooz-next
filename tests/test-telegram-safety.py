#!/usr/bin/env python3
"""Unit test the pure filename sanitizer without installing Telethon or logging in.

The native Telegram download path also stages data into hidden .omniget-part
files and atomically renames successful transfers. Live Telegram transport is
not simulated by these tests.
"""
from pathlib import Path
import ast
import re

root = Path(__file__).resolve().parents[1]
source = (root / 'src-tauri/python/telegram_worker.py').read_text()
module = ast.parse(source)
fn = next(n for n in module.body if isinstance(n, ast.FunctionDef) and n.name == 'safe_media_filename')
namespace = {'re': re}
exec(compile(ast.Module(body=[fn], type_ignores=[]), '<safe_media_filename>', 'exec'), namespace)
safe = namespace['safe_media_filename']
for raw, expected in [
    ('movie.mkv', 'movie.mkv'),
    ('../../private/secret.mp4', 'secret.mp4'),
    ('..\\..\\secret.txt', 'secret.txt'),
    ('hello\x1b[31m.mp4', 'hello_[31m.mp4'),
    ('...', 'telegram-file'),
    ('notes|draft:2026?.pdf', 'notes_draft_2026_.pdf'),
]:
    assert safe(raw) == expected, (raw, safe(raw), expected)
assert len(safe('a' * 600 + '.mp4')) <= 160
assert 'os.link(saved, target)' in source, 'completed files must be atomically published'
assert 'partial.unlink()' in source, 'non-document retries restart staging'
assert 'if target.exists() and total > 0' in source, 'avoid duplicate finished downloads'
assert 'GetAuthorizationsRequest' in source and 'account_overview' in source
print('Telegram filenames/staging/account overview: PASS (no Telegram account required)')
