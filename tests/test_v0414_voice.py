"""Voice 0.4.14: regressions for adaptive recording and safe command UX.

The build runner has no physical mic; native VoiceGate unit tests also exercise
synthetic PCM loudness traces when cargo test runs in GitHub Actions.
"""
from pathlib import Path
import re
import unittest

ROOT=Path(__file__).resolve().parents[1]


class VoiceRepairTests(unittest.TestCase):
    def test_recorder_calibration_and_bounds(self):
        source=(ROOT/'src-tauri/src/voice_capture.rs').read_text(encoding="utf-8")
        self.assertIn('struct VoiceGate',source)
        self.assertIn('self.noise*self.factor',source)
        self.assertIn('self.consecutive>=2',source)
        self.assertIn('reader.read_exact(&mut buffer)',source)
        self.assertIn('Duration::from_secs(14)',source)
        self.assertIn('Duration::from_secs(8)',source)
        self.assertIn('background_noise_does_not_open_capture',source)
        self.assertIn('higher_sensitivity_detects_quieter_speech',source)
        self.assertNotIn('amplitude>0.007',source)

    def test_confidence_and_timings_reach_webview_without_audio(self):
        native=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
        worker=(ROOT/'src-tauri/src/ai.rs').read_text(encoding="utf-8")
        bridge=(ROOT/'frontend/backend.ts').read_text(encoding="utf-8")
        self.assertIn('struct VoiceCaptureResult {text:String,confidence:f64,capture_ms:u64,recognition_ms:u64,noise_floor:f64,peak_rms:f64}',native)
        self.assertIn('capture_local_speech_detailed',native)
        self.assertIn('ai::transcribe_detailed(&c,captured.wav)',native)
        self.assertIn('pub(crate) struct Transcript',worker)
        self.assertIn('confidence:value.get("confidence")',worker)
        self.assertIn("invoke('capture_local_speech_detailed',{session:session??null,phase})",bridge)

    def test_idle_and_incorrect_transcripts_have_safe_recovery(self):
        source=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8")
        self.assertIn("if(flow==='idle')releaseSession()",source)
        self.assertIn('No clear speech. Session paused',source)
        self.assertIn('Review or correct your transcript before sending.',source)
        self.assertNotIn('await handleSpoken(spoken,id)',source)
        self.assertIn('lastCapture={...result,text:spoken}',source)
        self.assertIn("data-ai-action=\"direct-voice\"",source)
        self.assertIn("data-ai-action=\"test-voice\"",source)
        self.assertIn("data-ai-action=\"use-transcript\"",source)
        self.assertIn('requestId!==runID',source)
        self.assertIn('async function testMicrophone()',source)
        self.assertNotIn("setting('ai_local_voice_reply','true')",source)
        self.assertIn("setting('ai_local_voice_reply','false')",source)

    def test_one_utterance_commands_keep_confirmations(self):
        source=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8")
        for name in ('directRoutine','directTask','directComplete','directDelete'):
            self.assertRegex(source,rf'const {name}=clean\.match\(')
        self.assertIn("flow='confirm_add_routine'",source)
        self.assertIn("flow='confirm_add'",source)
        self.assertIn("flow='confirm_complete'",source)
        self.assertIn("flow='confirm_delete'",source)

    def test_settings_persist_and_validate(self):
        native=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
        frontend=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8")
        self.assertIn('"ai_local_voice_reply","ai_voice_sensitivity"',native)
        self.assertIn('key=="ai_voice_sensitivity"',native)
        self.assertIn("['low',t('Low",frontend)
        self.assertIn('ai_voice_sensitivity',frontend)
        css=(ROOT/'web/style.css').read_text(encoding="utf-8")
        self.assertIn('.ai-voice-diagnostics',css)
        self.assertIn('overflow-y:auto;scrollbar-width:thin;justify-content:flex-start',css)


if __name__=='__main__':
    unittest.main(verbosity=2)
