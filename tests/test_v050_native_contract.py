"""Contract guards; actual Rust parser tests run under cargo test in CI."""
from pathlib import Path
import unittest,json,re
ROOT=Path(__file__).resolve().parents[1]
class Release050(unittest.TestCase):
 def test_native_briefing_fixture_and_fail_closed(self):
  raw=(ROOT/'tests/fixtures/timeir-qom.html').read_text(encoding="utf-8");data=json.loads(json.loads(raw.split('self.__next_f.push(')[1].split(')</script>')[0])[1].split(':',1)[1]);p=data['defaultEphemeris']
  self.assertEqual((p['city_id'],p['city_title'],p['province_id']), (234,'قم',17));self.assertEqual((p['year'],p['month'],p['day']),(1405,9,11));self.assertEqual(p['azan_morning'],'05:27')
  source=(ROOT/'src-tauri/src/iran_briefing.rs').read_text(encoding="utf-8");self.assertIn('verified_fixture',source);self.assertIn('valid_prayers',source);self.assertIn('redirect(reqwest::redirect::Policy::none())',(ROOT/'src-tauri/src/network.rs').read_text(encoding="utf-8"));self.assertIn('Time.ir returned an outdated',source)
 def test_worker_is_bounded_and_native_window_resizable(self):
  a=(ROOT/'src-tauri/src/ai.rs').read_text(encoding="utf-8");self.assertGreaterEqual(a.count('recv_timeout(Duration::from_secs('),3)
  self.assertIn('worker.child.kill()',a);self.assertIn('let mut stdin=worker.stdin.take()',a)
  lib=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8");self.assertIn('fn resize_window(',lib);self.assertIn('width.clamp(390.0,2400.0)',lib);self.assertIn('iran_notified:{notification_key}',lib)
  config=json.loads((ROOT/'src-tauri/tauri.conf.json').read_text(encoding="utf-8"));self.assertTrue(config['app']['windows'][0]['resizable']);self.assertFalse(config['app']['windows'][0]['alwaysOnTop'])
 def test_same_deploy_contract(self):
  wf=(ROOT/'.github/workflows/linux-appimage.yml').read_text(encoding="utf-8");self.assertIn('--bundles appimage',wf);self.assertIn('secrets.SERV00_UPLOAD_TOKEN',wf);self.assertIn('secrets.SERV00_UPLOAD_URL',wf);self.assertNotIn('actions/upload-artifact',wf)
if __name__=='__main__':unittest.main(verbosity=2)
