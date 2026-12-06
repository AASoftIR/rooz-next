use crate::{models::MediaToolRequest, tools::system_tool};
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::process::Command;

pub async fn probe(input: &str) -> Result<Value> {
    let ffprobe = system_tool("ffprobe").ok_or_else(|| anyhow!("ffprobe is not installed. On Arch: sudo pacman -S ffmpeg"))?;
    let out = Command::new(ffprobe)
        .args(["-v","error","-show_format","-show_streams","-show_chapters","-of","json",input])
        .output().await.context("failed to start ffprobe")?;
    if !out.status.success() {
        return Err(anyhow!("ffprobe failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    serde_json::from_slice(&out.stdout).context("ffprobe returned invalid JSON")
}

pub async fn run(req: MediaToolRequest) -> Result<String> {
    if req.input.trim().is_empty() || req.output.trim().is_empty() { return Err(anyhow!("Input and output paths are required")); }
    let ffmpeg = system_tool("ffmpeg").ok_or_else(|| anyhow!("ffmpeg is not installed. On Arch: sudo pacman -S ffmpeg"))?;
    let mut cmd = Command::new(ffmpeg);
    cmd.arg("-hide_banner").arg("-y");
    if let Some(start)=nonempty(req.start.as_deref()) { cmd.arg("-ss").arg(start); }
    cmd.arg("-i").arg(&req.input);
    let secondary = nonempty(req.secondary_input.as_deref());
    if preset_needs_secondary(&req.preset) {
        let second = secondary.ok_or_else(|| anyhow!("This tool requires a secondary input"))?;
        cmd.arg("-i").arg(second);
    }
    if let Some(end)=nonempty(req.end.as_deref()) { cmd.arg("-to").arg(end); }

    let crf_h264=req.crf.unwrap_or(22).clamp(0,51).to_string();
    let crf_h265=req.crf.unwrap_or(27).clamp(0,51).to_string();
    let abr=req.audio_bitrate.as_deref().filter(|s|!s.trim().is_empty()).unwrap_or("192k");
    let vbr=req.video_bitrate.as_deref().filter(|s|!s.trim().is_empty());

    match req.preset.as_str() {
        "audio-mp3" => { cmd.args(["-vn","-c:a","libmp3lame","-q:a","0"]); }
        "audio-flac" => { cmd.args(["-vn","-c:a","flac"]); }
        "audio-wav" => { cmd.args(["-vn","-c:a","pcm_s16le"]); }
        "audio-aac" => { cmd.args(["-vn","-c:a","aac","-b:a",abr]); }
        "audio-opus" => { cmd.args(["-vn","-c:a","libopus","-b:a",abr]); }
        "remux-mkv" => { cmd.args(["-map","0","-c","copy"]); }
        "remux-mp4" => { cmd.args(["-map","0","-c","copy","-movflags","+faststart"]); }
        "compress-h264" => {
            cmd.args(["-map","0:v:0","-map","0:a?","-c:v","libx264","-preset","medium","-crf",&crf_h264,"-c:a","aac","-b:a",abr,"-movflags","+faststart"]);
            if let Some(v)=vbr { cmd.args(["-maxrate",v,"-bufsize",v]); }
        }
        "compress-h265" => { cmd.args(["-map","0:v:0","-map","0:a?","-c:v","libx265","-preset","medium","-crf",&crf_h265,"-c:a","aac","-b:a",abr]); }
        "compress-av1" => { cmd.args(["-map","0:v:0","-map","0:a?","-c:v","libsvtav1","-preset","8","-crf",&req.crf.unwrap_or(32).clamp(0,63).to_string(),"-c:a","libopus","-b:a",abr]); }
        "mobile-720p" => { cmd.args(["-vf","scale=-2:720:force_original_aspect_ratio=decrease","-c:v","libx264","-preset","faster","-crf","24","-c:a","aac","-b:a","128k","-movflags","+faststart"]); }
        "scale-1080p" => { cmd.args(["-vf","scale=-2:1080:force_original_aspect_ratio=decrease","-c:v","libx264","-preset","medium","-crf","21","-c:a","aac","-b:a",abr]); }
        "scale-4k" => { cmd.args(["-vf","scale=-2:2160:force_original_aspect_ratio=decrease","-c:v","libx265","-preset","medium","-crf",&crf_h265,"-c:a","aac","-b:a",abr]); }
        "resize-custom" => {
            let w=req.width.unwrap_or(-2); let h=req.height.unwrap_or(720);
            cmd.args(["-vf",&format!("scale={w}:{h}:force_original_aspect_ratio=decrease"),"-c:v","libx264","-crf",&crf_h264,"-c:a","aac","-b:a",abr]);
        }
        "fps-custom" => {
            let fps=req.fps.unwrap_or(30.0).clamp(1.0,240.0);
            cmd.args(["-vf",&format!("fps={fps}"),"-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]);
        }
        "clip-copy" => { cmd.args(["-map","0","-c","copy"]); }
        "clip-h264" => { cmd.args(["-map","0:v:0","-map","0:a?","-c:v","libx264","-preset","veryfast","-crf","20","-c:a","aac"]); }
        "gif" => { cmd.args(["-vf","fps=15,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse","-loop","0"]); }
        "thumbnail" => { cmd.args(["-frames:v","1","-q:v","2"]); }
        "frames" => { cmd.args(["-vf",&format!("fps={}",req.fps.unwrap_or(1.0).clamp(0.01,60.0)),"-q:v","2"]); }
        "normalize-audio" => { cmd.args(["-c:v","copy","-af","loudnorm=I=-16:TP=-1.5:LRA=11","-c:a","aac","-b:a",abr]); }
        "mute" => { cmd.args(["-an","-c:v","copy"]); }
        "subtitle-srt" => { cmd.args(["-map","0:s:0","-c:s","srt"]); }
        "burn-subtitles" => {
            let sub=escape_filter_path(secondary.unwrap());
            cmd.args(["-vf",&format!("subtitles='{sub}'"),"-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]);
        }
        "watermark" => {
            let pos=match req.position.as_deref().unwrap_or("bottom-right") {"top-left"=>"20:20","top-right"=>"W-w-20:20","bottom-left"=>"20:H-h-20",_=>"W-w-20:H-h-20"};
            cmd.args(["-filter_complex",&format!("[1:v]format=rgba,colorchannelmixer=aa=0.78[wm];[0:v][wm]overlay={pos}[v]"),"-map","[v]","-map","0:a?","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]);
        }
        "merge-av" => { cmd.args(["-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-shortest"]); }
        "concat-two" => { cmd.args(["-filter_complex","[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]","-map","[v]","-map","[a]","-c:v","libx264","-crf",&crf_h264,"-c:a","aac"]); }
        "rotate-90" => { cmd.args(["-vf","transpose=1","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]); }
        "flip-horizontal" => { cmd.args(["-vf","hflip","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]); }
        "flip-vertical" => { cmd.args(["-vf","vflip","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]); }
        "crop-square" => { cmd.args(["-vf","crop='min(iw,ih)':'min(iw,ih)'","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]); }
        "speed-2x" => { cmd.args(["-filter_complex","[0:v]setpts=0.5*PTS[v];[0:a]atempo=2.0[a]","-map","[v]","-map","[a]","-c:v","libx264","-crf",&crf_h264,"-c:a","aac"]); }
        "slow-half" => { cmd.args(["-filter_complex","[0:v]setpts=2.0*PTS[v];[0:a]atempo=0.5[a]","-map","[v]","-map","[a]","-c:v","libx264","-crf",&crf_h264,"-c:a","aac"]); }
        "denoise" => { cmd.args(["-vf","hqdn3d=1.5:1.5:6:6","-c:v","libx264","-crf",&crf_h264,"-c:a","copy"]); }
        "waveform" => { cmd.args(["-filter_complex","showwavespic=s=1600x480:colors=white","-frames:v","1"]); }
        other => return Err(anyhow!("unknown media preset: {other}")),
    }

    cmd.arg(&req.output).stdout(Stdio::null()).stderr(Stdio::piped());
    let out=cmd.output().await.context("failed to start ffmpeg")?;
    if !out.status.success() {
        let err=String::from_utf8_lossy(&out.stderr);
        let tail=err.lines().rev().take(24).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        return Err(anyhow!("ffmpeg failed:\n{tail}"));
    }
    Ok(req.output)
}

fn nonempty(value:Option<&str>)->Option<&str>{value.map(str::trim).filter(|s|!s.is_empty())}
fn preset_needs_secondary(preset:&str)->bool{matches!(preset,"burn-subtitles"|"watermark"|"merge-av"|"concat-two")}
fn escape_filter_path(path:&str)->String{path.replace('\\',"\\\\").replace(':',"\\:").replace('\'',"\\'")}

pub fn presets() -> Value {
    json!([
        {"id":"audio-mp3","label":"Extract MP3","group":"Audio","ext":"mp3"},{"id":"audio-flac","label":"Extract FLAC","group":"Audio","ext":"flac"},{"id":"audio-wav","label":"Extract WAV","group":"Audio","ext":"wav"},{"id":"audio-aac","label":"Extract AAC","group":"Audio","ext":"m4a"},{"id":"audio-opus","label":"Extract Opus","group":"Audio","ext":"opus"},
        {"id":"remux-mkv","label":"Remux MKV — no re-encode","group":"Container","ext":"mkv"},{"id":"remux-mp4","label":"Remux MP4 — no re-encode","group":"Container","ext":"mp4"},
        {"id":"compress-h264","label":"Compress H.264","group":"Encode","ext":"mp4"},{"id":"compress-h265","label":"Compress H.265 / HEVC","group":"Encode","ext":"mkv"},{"id":"compress-av1","label":"Compress AV1","group":"Encode","ext":"mkv"},
        {"id":"mobile-720p","label":"Mobile 720p","group":"Resize","ext":"mp4"},{"id":"scale-1080p","label":"Scale to 1080p","group":"Resize","ext":"mp4"},{"id":"scale-4k","label":"Scale to 4K","group":"Resize","ext":"mkv"},{"id":"resize-custom","label":"Custom dimensions","group":"Resize","ext":"mp4"},{"id":"fps-custom","label":"Change frame rate","group":"Resize","ext":"mp4"},
        {"id":"clip-copy","label":"Lossless clip","group":"Edit","ext":"mkv"},{"id":"clip-h264","label":"Frame-accurate clip","group":"Edit","ext":"mp4"},{"id":"rotate-90","label":"Rotate 90°","group":"Edit","ext":"mp4"},{"id":"flip-horizontal","label":"Flip horizontal","group":"Edit","ext":"mp4"},{"id":"flip-vertical","label":"Flip vertical","group":"Edit","ext":"mp4"},{"id":"crop-square","label":"Center crop square","group":"Edit","ext":"mp4"},{"id":"speed-2x","label":"Speed ×2","group":"Edit","ext":"mp4"},{"id":"slow-half","label":"Slow ×0.5","group":"Edit","ext":"mp4"},{"id":"denoise","label":"Video denoise","group":"Edit","ext":"mp4"},
        {"id":"gif","label":"Create GIF","group":"Create","ext":"gif"},{"id":"thumbnail","label":"Extract one frame","group":"Create","ext":"jpg"},{"id":"frames","label":"Extract frame sequence","group":"Create","ext":"jpg"},{"id":"waveform","label":"Audio waveform image","group":"Create","ext":"png"},
        {"id":"normalize-audio","label":"Normalize loudness","group":"Audio","ext":"mkv"},{"id":"mute","label":"Remove audio track","group":"Audio","ext":"mkv"},{"id":"subtitle-srt","label":"Extract subtitle to SRT","group":"Subtitles","ext":"srt"},{"id":"burn-subtitles","label":"Burn subtitle file","group":"Subtitles","ext":"mp4"},
        {"id":"watermark","label":"Overlay watermark image","group":"Compose","ext":"mp4"},{"id":"merge-av","label":"Replace/add audio track","group":"Compose","ext":"mp4"},{"id":"concat-two","label":"Join two videos","group":"Compose","ext":"mp4"}
    ])
}
