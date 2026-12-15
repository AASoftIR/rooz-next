"""v0.4.10 regression guards for fullscreen recovery and hands-free continuity."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]


class RecoveryTests(unittest.TestCase):
    def test_fullscreen_exit_never_uses_stale_kde_state(self):
        lib=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
        app=(ROOT/'frontend/app.ts').read_text(encoding="utf-8")
        self.assertIn('static FULLSCREEN_TARGET:AtomicBool',lib)
        self.assertIn('let next = !FULLSCREEN_TARGET.load(',lib)
        self.assertNotIn('let next = !window.is_fullscreen()',lib)
        self.assertIn('window.set_fullscreen(fullscreen)',lib)
        transition=lib.split('fn set_fullscreen_mode(',1)[1].split('/// Play',1)[0]
        self.assertNotIn('window.set_size(',transition)
        self.assertNotIn('window.set_position(',transition)
        self.assertIn('state.expanded?\'compact\':\'expand\'',app)
        self.assertIn('place_bottom_right(&window)',lib)

    def test_speaker_timeout_and_force_stop(self):
        output=(ROOT/'src-tauri/src/voice_output.rs').read_text(encoding="utf-8")
        front=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8")
        self.assertIn('ACTIVE_SPEECH',output)
        self.assertRegex(output,r'kill_child\(&?synth\)')
        self.assertRegex(output,r'kill_child\(&?player\)')
        self.assertIn('finish_child(',output)
        self.assertIn('Promise.race([',front)
        self.assertIn('backend.stopLocalSpeech()',front)
        self.assertNotIn('backend.speakLocal',front)

    def test_second_microphone_turn_recovers(self):
        front=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8")
        ai=(ROOT/'src-tauri/src/ai.rs').read_text(encoding="utf-8")
        self.assertIn('const session=nativeSession',front)
        self.assertIn("if(flow==='idle')releaseSession()",front)
        self.assertNotIn('window.setTimeout(()=>{void beginCapture(id);},120)',front)
        self.assertIn('LOCAL_WORKER.get_or_init',ai)
        self.assertIn('recv_timeout(Duration::from_secs(5))',ai)
        self.assertIn('Local recognition failed after restart',ai)
        self.assertIn('if voice {13}else{45}',ai)


if __name__=='__main__':
    unittest.main(verbosity=2)
