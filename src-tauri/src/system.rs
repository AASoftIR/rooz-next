use anyhow::{anyhow, Result};
use std::process::Command;

pub fn prepare_rtc_wake(epoch:i64)->Result<()> {
    if epoch<=0{return Err(anyhow!("invalid wake time"));}
    let status=Command::new("rtcwake").args(["-m","no","-t",&epoch.to_string()]).status()
        .map_err(|e|anyhow!("rtcwake is unavailable: {e}"))?;
    if !status.success(){return Err(anyhow!("rtcwake failed; your hardware/polkit may not permit RTC wake"));}
    Ok(())
}

pub fn final_action(action:&str)->Result<()> {
    let args:&[&str]=match action{
        "shutdown"=>&["poweroff"],
        "suspend"=>&["suspend"],
        "hibernate"=>&["hibernate"],
        "reboot"=>&["reboot"],
        "none"|""=>return Ok(()),
        other=>return Err(anyhow!("unsupported final action: {other}")),
    };
    let status=Command::new("systemctl").args(args).status()?;
    if status.success(){Ok(())}else{Err(anyhow!("systemctl {} failed",args[0]))}
}
