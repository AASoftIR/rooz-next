"""Execute actual SQLite migration and trigger definitions, including rollback."""
from pathlib import Path
import sqlite3, json, unittest
ROOT=Path(__file__).resolve().parents[1]
N=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
SQL=(ROOT/'src-tauri/src/daily_ledger.sql').read_text(encoding="utf-8")
class Ledger(unittest.TestCase):
 def db(self):
  db=sqlite3.connect(':memory:');db.execute('PRAGMA foreign_keys=ON')
  db.executescript('CREATE TABLE IF NOT EXISTS tasks('+N.split('CREATE TABLE IF NOT EXISTS tasks(',1)[1].split('")?;',1)[0])
  db.executescript('CREATE TABLE IF NOT EXISTS focus_sessions('+N.split('CREATE TABLE IF NOT EXISTS focus_sessions(',1)[1].split('")?;',1)[0])
  db.executescript((ROOT/'src-tauri/src/routines_schema.sql').read_text(encoding="utf-8"))
  db.execute("INSERT INTO tasks(id,title,due_date) VALUES(20,'Existing task','2026-12-06')")
  db.execute("INSERT INTO notes(id,title,body) VALUES(9,'Existing note','Keep me')")
  db.executescript(SQL);db.executescript(SQL)
  return db
 def test_actions_and_rollback(self):
  with self.db() as db:
   self.assertEqual(db.execute('SELECT COUNT(*) FROM daily_actions').fetchone()[0],0)
   db.execute("UPDATE tasks SET done=1 WHERE id=20")
   db.execute("UPDATE tasks SET done=1 WHERE id=20")
   db.execute("UPDATE tasks SET due_date='2026-12-07' WHERE id=20")
   db.execute("INSERT INTO routines(id,title,start_date) VALUES(5,'Courses','2026-12-06')")
   db.execute("INSERT INTO routine_items(id,routine_id,title) VALUES(12,5,'Read')")
   db.execute("INSERT INTO routine_item_completions(item_id,occurrence_date) VALUES(12,'2026-12-06')")
   db.execute("DELETE FROM routine_item_completions WHERE item_id=12")
   db.execute("INSERT INTO routine_completions(routine_id,occurrence_date) VALUES(5,'2026-12-06')")
   db.execute("INSERT INTO focus_sessions(task_id,started_at,completed_at,duration_seconds) VALUES(20,1,1501,1500)")
   db.execute("UPDATE notes SET body='Updated' WHERE id=9")
   db.execute("SAVEPOINT test");db.execute("DELETE FROM tasks WHERE id=20");db.execute("ROLLBACK TO test");db.execute("RELEASE test")
   self.assertEqual([x[0] for x in db.execute('SELECT kind FROM daily_actions ORDER BY id')],['task_completed','task_rescheduled','routine_created','step_created','step_completed','step_undone','routine_completed','focus_logged','note_edited'])
   self.assertEqual(db.execute('SELECT count(*) FROM tasks WHERE id=20').fetchone()[0],1)
 def test_previous_day_is_independent(self):
  with self.db() as db:
   payload=json.dumps({'date':'2026-12-05','details':[{'title':'Old course','done':False}]})
   db.execute('INSERT INTO daily_ledger VALUES(?,?,?)',('2026-12-05',payload,1))
   db.execute("UPDATE tasks SET title='New name' WHERE id=20")
   self.assertEqual(db.execute('SELECT payload FROM daily_ledger WHERE date=?',('2026-12-05',)).fetchone()[0],payload)
   self.assertEqual(db.execute('SELECT body FROM notes WHERE id=9').fetchone()[0],'Keep me')
 def test_native_contract(self):
  self.assertIn('fn prepare_resize(',N)
  self.assertNotIn('tauri::ResizeDirection',N);self.assertNotIn('window.start_resize_dragging(',N)
  self.assertIn('daily_ledger::ensure_day',N);self.assertIn('daily_ledger::history',N)
  app=(ROOT/'frontend/app.ts').read_text(encoding="utf-8");self.assertIn('backend.startResize',app);self.assertNotIn('backend.resizeWindow(',app)
  self.assertIn('showLocalAssistant(message)',app)
  self.assertIn('state.briefing.prayers&&snapshot.settings.iran_notifications',app)
  self.assertIn('rooz-companion-visibility',(ROOT/'frontend/companion.ts').read_text(encoding="utf-8"))
if __name__=='__main__':unittest.main(verbosity=2)
