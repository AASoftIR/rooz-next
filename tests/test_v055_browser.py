import importlib.util,json,sqlite3,sys,types,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('timeir_browser',ROOT/'scripts/timeir-browser.py'); mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
class FakeResponse:
    ok=True;url='https://www.time.ir/'
    def text(self):return '1:{"status_code":200,"data":{"city_id":234}}'
class FakeRequest:
    method='POST'
    def response(self):return FakeResponse()
class Control:
    def __init__(self,log,key):self.log=log;self.key=key
    def click(self):self.log.append(('click',self.key))
    def fill(self,v):self.log.append(('fill',self.key,v))
    @property
    def first(self):return self
class FakePage:
    url='https://www.time.ir/'
    def __init__(self,log):self.log=log
    def set_default_timeout(self,v):pass
    def on(self,event,fn):self.fn=fn
    def goto(self,*a,**kw):pass
    def content(self):return '<html>fixture</html>'
    def locator(self,key):return Control(self.log,key)
    def get_by_role(self,role,**kw):return Control(self.log,kw['name'])
    def wait_for_timeout(self,v):self.fn(FakeRequest())
    def wait_for_load_state(self,*a,**kw):pass
class FakeBrowser:
    def __init__(self,log):self.log=log
    def new_page(self,**kw):return FakePage(self.log)
    def close(self):self.log.append(('close',))
class FakePlaywright:
    def __init__(self,log):self.log=log;self.chromium=self
    def __enter__(self):return self
    def __exit__(self,*a):pass
    def launch(self,**kw):self.log.append(kw);return FakeBrowser(self.log)
class Test055(unittest.TestCase):
    def test_browser_uses_real_dropdown_identifiers_and_proxy(self):
        log=[];fake=types.ModuleType('playwright.sync_api');fake.sync_playwright=lambda:FakePlaywright(log)
        with patch.dict(sys.modules,{'playwright.sync_api':fake}):out=mod.run('socks5h://127.0.0.1:10808')
        self.assertEqual(log[0]['proxy']['server'],'socks5://127.0.0.1:10808')
        self.assertIn(('fill','#selectProvinceInput','قم'),log);self.assertIn(('fill','#selectCityInput','قم'),log)
        self.assertEqual(out['home'],'<html>fixture</html>');self.assertIn('city_id',out['responses'][0]);self.assertIn(('close',),log)
    def test_frame_migration_is_one_time(self):
        db=sqlite3.connect(':memory:');db.execute('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)');db.execute("INSERT INTO settings VALUES('window_frame','native')");db.commit()
        rust=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8");sql=rust.split('conn.execute_batch("BEGIN; INSERT INTO settings',1)[1].split('")?;',1)[0];sql='BEGIN; INSERT INTO settings'+sql
        db.executescript(sql);self.assertEqual(db.execute("SELECT value FROM settings WHERE key='window_frame'").fetchone()[0],'glass')
        db.execute("UPDATE settings SET value='native' WHERE key='window_frame'");db.commit();db.executescript(sql);self.assertEqual(db.execute("SELECT value FROM settings WHERE key='window_frame'").fetchone()[0],'native')
        config=json.loads((ROOT/'src-tauri/tauri.conf.json').read_text(encoding="utf-8"));self.assertFalse(config['app']['windows'][0]['decorations'])
if __name__=='__main__':unittest.main(verbosity=2)
