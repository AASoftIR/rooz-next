//! Linux microphone fallback for Tauri/WebKitGTK AppImages.
//! Uses the system PulseAudio/PipeWire compatibility stream (parec), not WebKit.
//! No temporary audio files are written; raw PCM is kept in memory and sent to STT.
use std::{io::Read,process::Stdio,sync::{atomic::{AtomicBool,AtomicU64,Ordering},mpsc,Arc,Mutex},thread,time::{Duration,Instant}};

static SESSION:AtomicU64=AtomicU64::new(0);
static FINISH_SESSION:AtomicU64=AtomicU64::new(u64::MAX);
pub fn finish_session(id:u64){if current(id){FINISH_SESSION.store(id,Ordering::SeqCst);}}
const RATE:usize=16000;
const MAX_LENGTH:Duration=Duration::from_secs(14);
const INITIAL_SILENCE:Duration=Duration::from_secs(8);
const END_SILENCE:Duration=Duration::from_millis(1250);

/// Use the first ~380 ms to learn the microphone's actual ambient level.
/// A fixed RMS threshold was keeping the mic open for 19 seconds in noisy rooms.
struct VoiceGate { noise:f64, samples:u32, consecutive:u8, peak:f64, factor:f64, minimum:f64 }
impl VoiceGate {
    fn new(sensitivity:&str)->Self {
        let (factor,minimum)=match sensitivity {
            "high"=>(1.65,0.003), "low"=>(3.2,0.009), _=>(2.25,0.005),
        };
        Self{noise:0.0,samples:0,consecutive:0,peak:0.0,factor,minimum}
    }
    fn observe(&mut self,amplitude:f64)->bool {
        self.peak=self.peak.max(amplitude);
        if self.samples<3 {
            self.noise=(self.noise*self.samples as f64+amplitude)/(self.samples+1) as f64;
            self.samples+=1;
            return false;
        }
        let threshold=(self.noise*self.factor).max(self.minimum);
        if amplitude>threshold {
            self.consecutive=self.consecutive.saturating_add(1);
        } else {
            self.consecutive=0;
            // Slowly adapt to fan/room noise but never chase a voice peak.
            self.noise=self.noise*0.92+amplitude*0.08;
        }
        self.consecutive>=2
    }
}

pub struct CaptureDiagnostic {pub wav:Vec<u8>,pub capture_ms:u64,pub noise_floor:f64,pub peak_rms:f64}

static RECORDER:Mutex<Option<Recorder>>=Mutex::new(None);
struct Recorder { id:u64, child:std::process::Child, rx:mpsc::Receiver<Vec<u8>>, accepting:Arc<AtomicBool>, overflow:Arc<AtomicBool>, noise:Option<f64> }
impl Drop for Recorder { fn drop(&mut self){self.accepting.store(false,Ordering::SeqCst);let _=self.child.kill();let _=self.child.wait();} }
// Clean up on a background thread even if a capture currently owns the mutex.
// Never kill a newer recording stream due to a late cancellation.
fn cleanup_stale(){thread::spawn(||{if let Ok(mut slot)=RECORDER.lock(){if slot.as_ref().map(|r|!current(r.id)).unwrap_or(false){*slot=None;}}});}
pub fn cancel() { SESSION.fetch_add(1,Ordering::SeqCst); cleanup_stale(); }
pub fn cancel_session(id:u64){if SESSION.compare_exchange(id,id.wrapping_add(1),Ordering::SeqCst,Ordering::SeqCst).is_ok(){cleanup_stale();}}
pub fn begin()->u64 {cancel();SESSION.load(Ordering::SeqCst)}
pub fn active()->bool {match RECORDER.try_lock(){Ok(slot)=>slot.as_ref().is_some_and(|r|current(r.id)),Err(_)=>true}}
pub fn current(id:u64)->bool {id==SESSION.load(Ordering::SeqCst)}

fn rms_i16(bytes:&[u8])->f64 {
    let mut sum=0.0;
    let mut count=0;
    for pair in bytes.chunks_exact(2) {
        let sample=i16::from_le_bytes([pair[0],pair[1]]) as f64/32768.0;
        sum+=sample*sample;
        count+=1;
    }
    if count==0 {0.0}else{(sum/count as f64).sqrt()}
}
fn wav(pcm:&[u8])->Vec<u8>{
    let mut result=Vec::with_capacity(44+pcm.len());
    result.extend_from_slice(b"RIFF");
    result.extend_from_slice(&(36u32+pcm.len() as u32).to_le_bytes());
    result.extend_from_slice(b"WAVEfmt ");
    result.extend_from_slice(&16u32.to_le_bytes());
    result.extend_from_slice(&1u16.to_le_bytes());
    result.extend_from_slice(&1u16.to_le_bytes());
    result.extend_from_slice(&(RATE as u32).to_le_bytes());
    result.extend_from_slice(&((RATE*2) as u32).to_le_bytes());
    result.extend_from_slice(&2u16.to_le_bytes());
    result.extend_from_slice(&16u16.to_le_bytes());
    result.extend_from_slice(b"data");
    result.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    result.extend_from_slice(pcm);
    result
}

pub fn capture()->Result<Vec<u8>,String> {capture_detailed("normal").map(|result|result.wav)}

pub fn capture_detailed(sensitivity:&str)->Result<CaptureDiagnostic,String> {
    let id=begin();let result=capture_session(id,sensitivity,"@DEFAULT_SOURCE@",|_|Ok(()));cancel_session(id);result
}
fn start_recorder(id:u64,source:&str)->Result<Recorder,String>{
    let mut child=crate::host_command::command("parec")
       .args(["--raw","--format=s16le","--rate=16000","--channels=1","--latency-msec=50"])
       .arg(format!("--device={source}")).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
       .spawn().map_err(|e|format!("Native microphone requires parec (libpulse): {e}"))?;
    let stdout=match child.stdout.take(){Some(pipe)=>pipe,None=>{let _=child.kill();let _=child.wait();return Err("No microphone stream".into());}};
    let (tx,rx)=mpsc::sync_channel::<Vec<u8>>(12);
    let accepting=Arc::new(AtomicBool::new(false));let active=accepting.clone();let overflow=Arc::new(AtomicBool::new(false));let over=overflow.clone();
    thread::spawn(move||{
        let mut reader=stdout;let mut buffer=[0u8;RATE*2/10];
        loop {if reader.read_exact(&mut buffer).is_err(){break;}
            // Drain continuously, but discard samples during AI replies and Piper playback.
            if active.load(Ordering::SeqCst) {match tx.try_send(buffer.to_vec()){
                Ok(())=>{},Err(mpsc::TrySendError::Full(_))=>{over.store(true,Ordering::SeqCst);},Err(mpsc::TrySendError::Disconnected(_))=>break,
            }}
        }
    });
    Ok(Recorder{id,child,rx,accepting,overflow,noise:None})
}
/// A session owns one host recording stream. No restart on silence or between turns.
/// The callback feeds speech frames to the local recognizer as they arrive.
pub fn capture_session(id:u64,sensitivity:&str,source:&str,mut feed:impl FnMut(&[u8])->Result<(),String>)->Result<CaptureDiagnostic,String>{
    let mut slot=RECORDER.lock().map_err(|_|"Microphone state unavailable")?;
    if !current(id){return Err("Voice session ended".into());}
    if slot.as_ref().map(|r|r.id)!=Some(id){*slot=None;*slot=Some(start_recorder(id,source)?);}
    let recorder=slot.as_mut().unwrap();
    while recorder.rx.try_recv().is_ok() {} // discard earlier buffered speech/playback
    recorder.overflow.store(false,Ordering::SeqCst);recorder.accepting.store(true,Ordering::SeqCst);
    let started=Instant::now();let mut first_speech=None;let mut last_speech=None;
    let mut last_frame=Instant::now();let mut raw=Vec::with_capacity(RATE*2*8);
    let mut pre_roll:Vec<u8>=Vec::with_capacity(RATE*2);let mut speech_chunks=0u32;let mut gate=VoiceGate::new(sensitivity);if let Some(noise)=recorder.noise{gate.noise=noise;gate.samples=3;}
    let result=(||->Result<CaptureDiagnostic,String>{
      while current(id) {
        if FINISH_SESSION.load(Ordering::SeqCst)==id{break;}
        if recorder.overflow.load(Ordering::SeqCst){return Err("Local recognizer could not keep up with microphone audio. Use a smaller model or close heavy applications.".into());}
        match recorder.rx.recv_timeout(Duration::from_millis(120)) {
          Ok(bytes)=>{
            last_frame=Instant::now();let amplitude=rms_i16(&bytes);let is_speech=gate.observe(amplitude);
            if is_speech {if first_speech.is_none(){first_speech=Some(Instant::now());raw.extend_from_slice(&pre_roll);feed(&pre_roll)?;}last_speech=Some(Instant::now());speech_chunks+=1;}
            if first_speech.is_some(){raw.extend_from_slice(&bytes);feed(&bytes)?;}
            else {pre_roll.extend_from_slice(&bytes);if pre_roll.len()>RATE*2 {let discard=pre_roll.len()-RATE*2;pre_roll.drain(..discard);}}
          }
          Err(mpsc::RecvTimeoutError::Disconnected)=>return Err("Microphone stream ended. Check the default input in KDE Sound.".into()),
          Err(mpsc::RecvTimeoutError::Timeout)=>{},
        }
        if last_frame.elapsed()>Duration::from_secs(3){return Err("Microphone is connected but sending no audio. Check wpctl status.".into());}
        if first_speech.is_none()&&started.elapsed()>INITIAL_SILENCE{break;}
        if let (Some(first),Some(last))=(first_speech,last_speech){if first.elapsed()>=MAX_LENGTH||last.elapsed()>END_SILENCE{break;}}
      }
      if !current(id){return Err("Voice session ended".into());}
      let audio=if first_speech.is_none()||speech_chunks<2 {Vec::new()}else{wav(&raw)};
      Ok(CaptureDiagnostic{wav:audio,capture_ms:started.elapsed().as_millis() as u64,noise_floor:gate.noise,peak_rms:gate.peak})
    })();
    recorder.accepting.store(false,Ordering::SeqCst);recorder.noise=Some(gate.noise);
    // One intentional dictation, one recorder; release before recognition finalization.
    *slot=None;
    result
}

#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn old_session_cannot_cancel_new_session(){let old=begin();let fresh=begin();assert!(!current(old));cancel_session(old);assert!(current(fresh));cancel_session(fresh);assert!(!current(fresh));}
 #[test]fn silence_has_zero_rms(){assert_eq!(rms_i16(&[0;100]),0.0);}
 #[test]fn voice_level_is_detected(){assert!(rms_i16(&[0xff,0x7f,0,0])>0.6);}
 #[test]fn wav_file_header_is_valid(){let b=wav(&[0,0,1,0]);assert_eq!(&b[..4],b"RIFF");assert_eq!(&b[8..12],b"WAVE");assert_eq!(u32::from_le_bytes(b[24..28].try_into().unwrap()),16000);assert_eq!(b.len(),48);}
 #[test]fn background_noise_does_not_open_capture(){let mut gate=VoiceGate::new("normal");for _ in 0..30 {assert!(!gate.observe(0.014));}}
 #[test]fn sustained_voice_opens_gate_after_two_chunks(){let mut gate=VoiceGate::new("normal");for _ in 0..4 {assert!(!gate.observe(0.004));}assert!(!gate.observe(0.03));assert!(gate.observe(0.03));}
 #[test]fn transient_noise_does_not_open_gate(){let mut gate=VoiceGate::new("normal");for _ in 0..4 {gate.observe(0.004);}assert!(!gate.observe(0.08));assert!(!gate.observe(0.004));assert!(!gate.observe(0.08));}
 #[test]fn higher_sensitivity_detects_quieter_speech(){let mut high=VoiceGate::new("high");let mut low=VoiceGate::new("low");for _ in 0..4{high.observe(0.004);low.observe(0.004);}assert!(!high.observe(0.012));assert!(high.observe(0.012));assert!(!low.observe(0.012));assert!(!low.observe(0.012));}
}
