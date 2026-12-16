"""Exercise streaming IPC with a deterministic recognizer (no real microphone/model)."""
import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
MOCK='''
import json
class Model:
 def __init__(self,path): self.path=path
class KaldiRecognizer:
 def __init__(self,model,rate,grammar=None): self.data=b''; self.grammar=grammar
 def SetWords(self,b): pass
 def AcceptWaveform(self,data): self.data+=data; return False
 def FinalResult(self):
  if b'badlang' in self.data: text='şimdi göster'
  elif b'silent' in self.data or not self.data: text='[BLANK_AUDIO]'
  elif b'unclear' in self.data: text='show routines'
  elif self.grammar: text='yes' if b'yes' in self.data else '[unk]'
  else: text='show routines'
  return json.dumps({'text':text,'result':[{'word':text,'conf':0.1 if b'unclear' in self.data else 0.95}]})
def SetLogLevel(x):pass
'''
class StreamingTests(unittest.TestCase):
 def test_streaming_turns_and_language(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);(root/'vosk.py').write_text(MOCK, encoding="utf-8");model=root/'vosk-model-small-en-us-0.15';(model/'graph').mkdir(parents=True)
   for f in ['Gr.fst','HCLr.fst']:(model/'graph'/f).touch()
   proc=subprocess.Popen([sys.executable,'-u',str(ROOT/'voice/worker.py'),str(model)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={**os.environ,'PYTHONPATH':tmp})
   try:
    self.assertEqual(json.loads(proc.stdout.readline())['language'],'en')
    for phase,chunks,want in [('dictation',[b'show ',b'routines'],'show routines'),('dictation',[b'silent'],'') ,('dictation',[b'badlang'],''),('dictation',[b'unclear'],''),('confirm',[b'yes'],'yes'),('confirm',[b'random'],''),('dictation',[b'voice'],'show routines')]:
     proc.stdin.write(f'BEGIN {phase}\n'.encode())
     for chunk in chunks:proc.stdin.write(f'CHUNK {len(chunk)}\n'.encode()+chunk);proc.stdin.flush()
     proc.stdin.write(b'END\n');proc.stdin.flush();self.assertEqual(json.loads(proc.stdout.readline())['text'],want)
     self.assertIsNone(proc.poll())
   finally:
    proc.stdin.close();proc.wait(timeout=5);proc.stdout.close();proc.stderr.close()
 def test_single_recorder_session_and_cancellation_wiring(self):
  r=(ROOT/'src-tauri/src/voice_capture.rs').read_text(encoding="utf-8");a=(ROOT/'src-tauri/src/ai.rs').read_text(encoding="utf-8");f=(ROOT/'frontend/assistant.ts').read_text(encoding="utf-8");lib=(ROOT/'src-tauri/src/lib.rs').read_text(encoding="utf-8")
  self.assertEqual(r.count('host_command::command("parec")'),1)
  self.assertIn('slot.as_ref().map(|r|r.id)!=Some(id)',r);self.assertIn('recorder.accepting.store(false',r);self.assertIn('SESSION.compare_exchange(id',r);self.assertIn('if !current(id)',r)
  self.assertIn('feed(&bytes)?',r);self.assertIn('CHUNK {}',a);self.assertIn('BEGIN {}',a);self.assertIn('worker_result(worker)',a)
  self.assertIn('releaseSession()',f);self.assertIn('No clear speech. Session paused',f);self.assertIn('rooz-window-hidden',lib)
  self.assertIn('Reply ONLY in English',a);self.assertIn('Reply ONLY in Persian',a);self.assertNotIn('/audio/transcriptions',a)
  self.assertIn('flow.startsWith(\'confirm_\')',f);self.assertIn('I could not identify a command or question',f)
if __name__=='__main__':unittest.main(verbosity=2)
