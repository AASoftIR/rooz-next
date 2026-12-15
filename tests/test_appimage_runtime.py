"""Regression guards for local STT, AppImage runtime paths and KWin startup."""
from pathlib import Path
import unittest
ROOT=Path(__file__).resolve().parents[1]
class RuntimeTests(unittest.TestCase):
    def test_no_curl_subprocess_in_ai(self):
        src=(ROOT/'src-tauri/src/ai.rs').read_text(encoding="utf-8")
        self.assertNotIn('Command::new("curl")',src)
        self.assertNotIn('curl(db,',src)
        net=(ROOT/'src-tauri/src/network.rs').read_text(encoding="utf-8")
        self.assertIn('Client::builder()',net)
        self.assertIn('.no_proxy()',net)
        self.assertIn('reqwest::Proxy::all',net)
        self.assertNotIn('/audio/transcriptions',src)
        self.assertNotIn('multipart(Form::new()',src)
        self.assertIn('host_command::command("python3")',src)
        self.assertIn('static LOCAL_WORKER',src)
        self.assertIn('bearer_auth(&key)',src)
    def test_child_process_does_not_inherit_appimage_library_shadowing(self):
        src=(ROOT/'src-tauri/src/host_command.rs').read_text(encoding="utf-8")
        self.assertIn('LD_LIBRARY_PATH',src)
        self.assertIn('APPDIR',src)
        self.assertIn('is_appimage_path',src)
        for filename in ['voice_capture.rs','ai.rs','lib.rs']:
            self.assertIn('host_command::command', (ROOT/'src-tauri/src'/filename).read_text(encoding="utf-8"))
    def test_kwin_registration_and_upgrade(self):
        src=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
        self.assertIn('kpackagetool6',src)
        self.assertIn('unloadScript',src)
        self.assertIn('include_str!("../../packaging/kwin/roozanchor/contents/code/main.js")',src)
        self.assertIn('"--install-kde-anchor"',src)
        shell=(ROOT/'scripts/install-kde-anchor.sh').read_text(encoding="utf-8")
        self.assertIn('kpackagetool6',shell)
        self.assertIn('reconfigure',shell)
if __name__=='__main__':unittest.main(verbosity=2)
