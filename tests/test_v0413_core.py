"""v0.4.13 additive DB migration and source wiring checks.

This runs with the GitHub runner's Python sqlite3, not a newer SQLite CLI.
"""
from pathlib import Path
import sqlite3
import unittest

ROOT=Path(__file__).resolve().parents[1]
NATIVE=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
VIEW=(ROOT/'frontend/views.ts').read_text(encoding="utf-8")
APP=(ROOT/'frontend/app.ts').read_text(encoding="utf-8")
CSS=(ROOT/'web/style.css').read_text(encoding="utf-8")
SPEECH=(ROOT/'src-tauri/src/voice_output.rs').read_text(encoding="utf-8")


class AutopilotMigrationTests(unittest.TestCase):
    def database(self):
        db=sqlite3.connect(':memory:')
        db.execute('PRAGMA foreign_keys=ON')
        # An old database has existing tasks and notes; it should not need
        # recreation, new runtime functions, or destructive column changes.
        db.executescript('''
        CREATE TABLE tasks(id INTEGER PRIMARY KEY,title TEXT NOT NULL);
        CREATE TABLE notes(id INTEGER PRIMARY KEY,body TEXT NOT NULL);
        INSERT INTO tasks VALUES(8,'My original errand');
        INSERT INTO notes VALUES(3,'Keep this original note');
        ''')
        sql=NATIVE.split('CREATE TABLE IF NOT EXISTS focus_sessions(',1)[1].split('")?;',1)[0]
        db.executescript('CREATE TABLE IF NOT EXISTS focus_sessions('+sql)
        return db

    def test_migration_preserves_previous_tasks_and_notes(self):
        with self.database() as db:
            self.assertEqual(db.execute('SELECT title FROM tasks WHERE id=8').fetchone()[0],'My original errand')
            self.assertEqual(db.execute('SELECT body FROM notes WHERE id=3').fetchone()[0],'Keep this original note')
            db.execute('INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(8,1,1501,1500)')
            self.assertEqual(db.execute('SELECT COUNT(*) FROM focus_sessions').fetchone()[0],1)
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(999,1,1501,1500)')
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute('INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(8,1,2,5)')
            db.execute('DELETE FROM tasks WHERE id=8')
            self.assertIsNone(db.execute('SELECT task_id FROM focus_sessions LIMIT 1').fetchone()[0])

    def test_native_command_validation_is_atomic(self):
        self.assertIn('SAVEPOINT rooz_autoplan',NATIVE)
        self.assertIn('ROLLBACK TO SAVEPOINT rooz_autoplan',NATIVE)
        self.assertIn("AND due_time='' AND done=0 AND recurrence='none'",NATIVE)
        self.assertIn('fn log_focus_session',NATIVE)
        self.assertIn('focus_sessions: Vec<FocusSession>',NATIVE)
        self.assertIn('focus_history(c)?',NATIVE)
        self.assertIn('apply_day_plan,log_focus_session',NATIVE)

    def test_user_interface_has_explicit_confirmation_and_accessible_controls(self):
        self.assertIn('id="autoplan-form"',VIEW)
        self.assertIn('data-action="refresh-autoplan"',VIEW)
        self.assertIn('id="focus-target"',VIEW)
        self.assertIn("case 'refresh-autoplan'",APP)
        self.assertIn("case 'focus-task'",APP)
        self.assertIn('confirm(state.language',APP)
        self.assertIn('body.performance-eco .ambient',CSS)
        self.assertIn('async fn stop_local_speech()',NATIVE)
        self.assertIn('spawn_blocking(voice_output::stop)',NATIVE)
        self.assertIn('let cancelled_through=SPEECH_SESSION.fetch_add',SPEECH)


if __name__=='__main__':
    unittest.main(verbosity=2)
