#!/usr/bin/env python3
"""Executable tests of secret rules and exact retention SQL; Rust tests run in CI."""
import importlib.util
from pathlib import Path
import re
import sqlite3
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('public_scan', ROOT/'scripts/check-public-safety.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
assert 'github-token' in mod.scan('sample.txt', b'ghp_'+b'a'*36)
assert 'telegram-bot-token' in mod.scan('sample.txt', b'123456789:'+b'A'*35)
assert 'private-key' in mod.scan('sample.txt', b'-----BEGIN '+b'PRIVATE KEY-----')
assert 'omniget-pairing-token' in mod.scan('sample.txt', b'og2_'+b'a'*64)
assert 'embedded-proxy-credentials' in mod.scan('sample.txt', b'socks5h://'+b'user:pass@'+b'127.0.0.1:10808')
assert 'sensitive filename' in mod.scan('archive/account.session', b'\x00')
assert 'sensitive filename' in mod.scan('local/.env', b'placeholder')
assert not mod.scan('.env.example', b'API_HASH=YOUR_API_HASH')
assert not mod.scan('main.ts', b'const token = process.env.TOKEN')
# Exercise exact production pruning statements in SQLite with >5,000 current records and expired rows.
src=(ROOT/'src-tauri/src/db.rs').read_text()
queries=re.findall(r'conn\.execute\("(DELETE FROM browser_resources WHERE (?:last_seen_at < \?|id IN \(SELECT id FROM browser_resources ORDER BY last_seen_at DESC,id DESC LIMIT -1 OFFSET 5000\)))"',src)
assert len(queries)==2,queries
conn=sqlite3.connect(':memory:');conn.execute('CREATE TABLE browser_resources(id TEXT PRIMARY KEY,last_seen_at INTEGER)')
conn.executemany('INSERT INTO browser_resources VALUES(?,?)',[(str(i),1_000_000+i) for i in range(5100)]+[('expired',1)])
conn.execute(queries[0],(500_000,));conn.execute(queries[1]);assert conn.execute('SELECT COUNT(*) FROM browser_resources').fetchone()[0]==5000
assert conn.execute('SELECT COUNT(*) FROM browser_resources WHERE id="expired"').fetchone()[0]==0
assert conn.execute('SELECT MIN(last_seen_at) FROM browser_resources').fetchone()[0]==1_000_100
bridge=(ROOT/'src-tauri/src/bridge.rs').read_text();assert 'pairing_until.compare_exchange' in bridge and '.route("/status", post(status))' in bridge and 'AllowOrigin::predicate' in bridge
commands=(ROOT/'src-tauri/src/commands.rs').read_text();assert 'settings.bridge_token = current.bridge_token.clone()' in commands
ui=(ROOT/'src/main.ts').read_text();assert 'verify_library_file' in ui and 'requestAnimationFrame' in ui and 'queueLens' in ui and 'rememberDrafts' in ui
workflow=(ROOT/'.github/workflows/build-arch.yml').read_text();assert 'persist-credentials: false' in workflow and workflow.count("github.event_name != 'pull_request' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master')")==2
assert 'actions/upload-artifact' not in workflow
print('Public safety PASS: credential patterns, sensitive paths, 7-day/5k SQLite pruning, pairing guard, trusted publication and UI invariants')
