"""Run exact SQL from Rust against disposable SQLite. Does not compile native code."""
import re
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

root = Path(__file__).resolve().parents[1]
rust = (root / 'src-tauri/src/lib.rs').read_text(encoding='utf-8')
q = re.search(r'"(SELECT id FROM tasks WHERE title=\?1 AND details=\?2 AND due_date=\?3 AND due_time=\?4 AND recurrence=\?5 ORDER BY id LIMIT 1)"', rust).group(1)
with tempfile.TemporaryDirectory() as td:
    # sqlite3.Connection.__exit__ commits/rolls back, but does not close.
    # Close both handles before TemporaryDirectory cleanup, especially on Windows.
    with closing(sqlite3.connect(Path(td) / 'test.sqlite')) as db:
        db.execute('CREATE TABLE tasks(id INTEGER PRIMARY KEY,title TEXT,details TEXT,due_date TEXT,due_time TEXT,recurrence TEXT,done INTEGER)')
        db.execute('INSERT INTO tasks VALUES(42,?,?,?,?,?,1)', ('Study','notes','2026-12-14','17:00','weekly'))
        db.commit()
        backup = Path(td) / 'backup.sqlite'
        db.execute('VACUUM INTO ?', (str(backup),))
        assert backup.exists()
        assert db.execute(q, ('Study','notes','2026-12-14','17:00','weekly')).fetchone() == (42,)
        assert db.execute(q, ('Study','notes','2026-12-14','18:00','weekly')).fetchone() is None
        db.execute('SAVEPOINT rooz_import_backup')
        db.execute('INSERT INTO tasks VALUES(43,?,?,?,?,?,0)', ('New','','2026-12-14','18:00','none'))
        db.execute('ROLLBACK TO SAVEPOINT rooz_import_backup')
        db.execute('RELEASE SAVEPOINT rooz_import_backup')
        assert db.execute('SELECT id,done FROM tasks').fetchall() == [(42,1)]
        with closing(sqlite3.connect(backup)) as saved:
            assert saved.execute('SELECT id,done FROM tasks').fetchall() == [(42,1)]
print('PASS exact calendar dedup SQL, existing completion preserved, backup and transaction rollback on disposable database')
