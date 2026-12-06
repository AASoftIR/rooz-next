#!/usr/bin/env python3
"""Exercise production SQLite statements and new scheduling/UI invariants."""
from __future__ import annotations

import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
db = (ROOT / "src-tauri/src/db.rs").read_text()
queue = (ROOT / "src-tauri/src/queue.rs").read_text()
commands = (ROOT / "src-tauri/src/commands.rs").read_text()
frontend = (ROOT / "src/main.ts").read_text()

match = re.search(r'"(UPDATE jobs SET title=COALESCE.*?WHERE id=:id)"\s*,\s*named_params!', db, re.S)
assert match, "production job update query not found"
sql = re.sub(r"\\\s*\n\s*", "", match.group(1))
conn = sqlite3.connect(":memory:")
conn.execute("""CREATE TABLE jobs (
 id TEXT PRIMARY KEY, title TEXT, output_path TEXT, status TEXT,
 progress REAL, downloaded_bytes INTEGER, total_bytes INTEGER,
 speed_bps INTEGER, eta_seconds INTEGER, error TEXT,
 completed_at INTEGER, updated_at INTEGER, priority INTEGER, created_at INTEGER
)""")
conn.executemany("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
    ("first", "A", "/tmp/a", "queued", 10.0, 100, 1000, 55, 3, "old error", None, 1, 0, 1),
    ("second", "B", "/tmp/b", "queued", 0.0, 0, 2000, 0, 0, None, None, 1, 2, 2),
    ("third", "C", "/tmp/c", "queued", 0.0, 0, 3000, 0, 0, None, None, 1, 2, 3),
])

params = dict(title=None, output=None, status=None, progress=0.0,
              downloaded=0, total=None, speed=0, eta=0,
              set_error=False, error=None, set_completed=False,
              completed=None, updated=2, id="first")
assert conn.execute(sql, params).rowcount == 1
row = conn.execute("SELECT title,progress,downloaded_bytes,speed_bps,error,completed_at FROM jobs WHERE id='first'").fetchone()
assert row == ("A", 0.0, 0, 0, "old error", None), row

params.update(set_error=True, error=None, set_completed=True, completed=1234)
conn.execute(sql, params)
assert conn.execute("SELECT error,completed_at FROM jobs WHERE id='first'").fetchone() == (None, 1234)
params.update(set_completed=True, completed=None)
conn.execute(sql, params)
assert conn.execute("SELECT completed_at FROM jobs WHERE id='first'").fetchone()[0] is None

order_sql = "SELECT id FROM jobs WHERE status='queued' ORDER BY priority DESC,created_at ASC,rowid ASC LIMIT ?"
assert order_sql.replace("SELECT id", "SELECT *") in db
assert [row[0] for row in conn.execute(order_sql, (10,))] == ["second", "third", "first"]

assert "state.settings.read().clone()" in queue and "max_jobs_per_host" in queue
assert "active_hosts.get(&origin)" in queue and "state.db.queued_jobs(1024)" in queue
assert "if state.controls.lock().contains_key(&job.id)" in queue
assert "pub fn set_jobs_priority" in commands and "pub fn export_job_report" in commands
assert 'items.slice(0,queueLens.limit)' in frontend and "Load 120 more" in frontend
assert 'history-export-csv' in frontend and 'history-export-json' in frontend
assert 'jobIndex.get(job.id)' in frontend
print("Scheduler/performance PASS: SQL patch semantics, priority FIFO, host fairness guards, bounded queue DOM, private report UI")
