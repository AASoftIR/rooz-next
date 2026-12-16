"""Regression: reproduce Windows legacy decoding on any host."""
import ast
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
original_read_text = Path.read_text

def legacy_read_text(self, encoding=None, *args, **kwargs):
    return original_read_text(self, encoding or 'cp1252', *args, **kwargs)

# Verify the fixture really triggers the original failure.
try:
    original_read_text(ROOT / 'src-tauri/src/lib.rs', encoding='cp1252')
except UnicodeDecodeError:
    pass
else:
    raise AssertionError('Expected original legacy decoding to fail')

with patch.object(Path, 'read_text', legacy_read_text):
    runpy.run_path(str(ROOT / 'tests/test_v058_import_sql.py'), run_name='__main__')
    ns = runpy.run_path(str(ROOT / 'tests/test_v057_publish.py'))
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(ns['PublishTest']))
    assert result.wasSuccessful()

# Source-reading tests must not depend on the OS locale.
for file in (ROOT / 'tests').rglob('*.py'):
    tree = ast.parse(file.read_text(encoding='utf-8'))
    for call in ast.walk(tree):
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and call.func.attr in {'read_text', 'write_text'}:
            # positional encoding is supported by Path, too.
            positional = 1 if call.func.attr == 'read_text' else 2
            assert len(call.args) >= positional or any(k.arg == 'encoding' for k in call.keywords), f'{file.name}:{call.lineno}: implicit encoding'
print('PASS cp1252 regression and explicit source-test encoding audit')
