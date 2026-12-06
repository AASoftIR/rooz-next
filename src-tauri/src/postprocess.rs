use crate::{models::JobPatch, state::AppState};
use anyhow::{anyhow, Context, Result};
use sha2::{Digest, Sha256};
use std::{io::Read, path::{Path, PathBuf}, process::Stdio};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

pub async fn after_success(state:&AppState,app:&AppHandle,job_id:&str)->Result<()> {
    let Some(job)=state.db.get_job(job_id)? else{return Ok(())};
    let path=PathBuf::from(&job.output_path);
    if !path.is_file(){return Ok(());}
    let settings=state.settings.read().clone();
    if settings.verify_checksums {
        if let Some(expected)=job.metadata.get("checksum_sha256").and_then(|v|v.as_str()).filter(|s|!s.trim().is_empty()) {
            let expected=expected.trim().to_ascii_lowercase();
            let file=path.clone();
            let actual=tokio::task::spawn_blocking(move||sha256_file(&file)).await??;
            if actual!=expected {
                state.db.update_job(job_id,&JobPatch{status:Some("failed".into()),error:Some(Some(format!("SHA-256 mismatch: expected {expected}, got {actual}"))),..Default::default()})?;
                emit(state,app,job_id);
                // The job is intentionally converted to a failed terminal state
                // with the detailed mismatch above. Do not bubble a generic error
                // that would overwrite that useful diagnostic in the queue runner.
                return Ok(());
            }
            let _=app.emit("postprocess",serde_json::json!({"job_id":job_id,"action":"checksum","sha256":actual}));
        }
    }
    if settings.auto_extract_archives && is_archive(&path) {
        let target=extraction_dir(&path);
        // Never merge an untrusted archive into an existing directory.
        tokio::fs::create_dir(&target).await.context("Extraction folder already exists or cannot be created; refusing overwrite")?;
        extract_archive(&path,&target).await?;
        let _=app.emit("postprocess",serde_json::json!({"job_id":job_id,"action":"extract","target":target}));
    }
    Ok(())
}

pub fn inspect_checksum(path: &Path, expected: Option<&str>) -> Result<serde_json::Value> {
    let expected = expected.map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty());
    if expected.as_ref().is_some_and(|s| s.len()!=64 || !s.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(anyhow!("Expected SHA-256 must contain exactly 64 hexadecimal characters"));
    }
    let before = std::fs::symlink_metadata(path)?;
    if !before.is_file() { return Err(anyhow!("Verification requires a regular file, not a directory or symlink")); }
    let actual = sha256_file(path)?;
    let after = std::fs::symlink_metadata(path)?;
    if !after.is_file() || before.len()!=after.len() || before.modified()? != after.modified()? {
        return Err(anyhow!("File changed during verification; try again"));
    }
    let matches = expected.as_ref().map(|s| s == &actual);
    Ok(serde_json::json!({"sha256":actual,"size":after.len(),"matches":matches}))
}

fn sha256_file(path:&Path)->Result<String>{
    let mut f=std::fs::File::open(path)?;let mut h=Sha256::new();let mut buf=vec![0u8;1024*1024];
    loop{let n=f.read(&mut buf)?;if n==0{break;}h.update(&buf[..n]);}
    Ok(format!("{:x}",h.finalize()))
}
fn is_archive(path:&Path)->bool{
    let name=path.file_name().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    [".zip",".7z",".rar",".tar",".tar.gz",".tgz",".tar.xz",".txz",".tar.zst",".tzst"].iter().any(|e|name.ends_with(e))
}
fn extraction_dir(path:&Path)->PathBuf{
    let parent=path.parent().unwrap_or(Path::new("."));let mut name=path.file_name().and_then(|s|s.to_str()).unwrap_or("archive").to_string();
    for ext in [".tar.gz",".tar.xz",".tar.zst",".zip",".7z",".rar",".tar",".tgz",".txz",".tzst"]{if name.to_ascii_lowercase().ends_with(ext){name.truncate(name.len()-ext.len());break;}}
    parent.join(format!("{name}.extracted"))
}
async fn extract_archive(path:&Path,target:&Path)->Result<()> {
    let tool=which::which("bsdtar").or_else(|_|which::which("7z")).context("Install libarchive/bsdtar or 7zip for automatic extraction")?;
    let is_7z = tool
        .file_name()
        .and_then(|s| s.to_str())
        .map(|name| name.contains("7z"))
        .unwrap_or(false);
    let mut cmd = Command::new(&tool);
    if is_7z {
        cmd.arg("x")
            .arg(format!("-o{}", target.display()))
            .arg("-y")
            .arg(path);
    } else {
        cmd.args(["-xf"]).arg(path).arg("-C").arg(target);
    }
    let out=cmd.stdout(Stdio::null()).stderr(Stdio::piped()).output().await?;
    if !out.status.success(){return Err(anyhow!("archive extraction failed: {}",String::from_utf8_lossy(&out.stderr).trim()));}
    Ok(())
}
fn emit(state:&AppState,app:&AppHandle,id:&str){if let Ok(Some(j))=state.db.get_job(id){let _=app.emit("job-update",j);}}

#[cfg(test)]
mod integrity_tests {
    use super::inspect_checksum;
    #[test]
    fn actual_sha256_and_mismatch_and_invalid_reference() {
        let directory = std::env::temp_dir().join(format!("omniget-hash-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let file = directory.join("fixture.txt");
        std::fs::write(&file, b"abc").unwrap();
        let hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let result = inspect_checksum(&file, Some(hash)).unwrap();
        assert_eq!(result["sha256"].as_str(), Some(hash));
        assert_eq!(result["matches"].as_bool(), Some(true));
        assert_eq!(inspect_checksum(&file, Some(&"0".repeat(64))).unwrap()["matches"].as_bool(), Some(false));
        assert!(inspect_checksum(&file, Some("bad")).is_err());
        assert!(inspect_checksum(&directory, None).is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
