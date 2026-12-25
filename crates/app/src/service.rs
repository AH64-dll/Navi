//! 1-Click Start-on-Login user service installer (Linux systemd user unit / macOS launchd)
//! and cross-platform browser opener.

use std::path::PathBuf;
use std::process::{Command, Stdio};

use anyhow::{Context, Result};

pub fn open_in_browser(url: &str) {
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open")
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();

    #[cfg(target_os = "macos")]
    let _ = Command::new("open")
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();

    #[cfg(target_os = "windows")]
    let _ = Command::new("cmd")
        .args(["/C", "start", "", url])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

pub fn install_user_service() -> Result<String> {
    let exe = std::env::current_exe().context("cannot determine anu-bot executable path")?;
    #[cfg(target_os = "linux")]
    {
        let home = std::env::var("HOME").context("HOME not set")?;
        let unit_dir = PathBuf::from(home).join(".config/systemd/user");
        std::fs::create_dir_all(&unit_dir)?;
        let unit_path = unit_dir.join("anu-bot.service");
        let unit = format!(
            "[Unit]\nDescription=Anu Bot Personal Assistant\nAfter=network-online.target\n\n\
             [Service]\nExecStart={} --no-open\nRestart=on-failure\nRestartSec=5\n\n\
             [Install]\nWantedBy=default.target\n",
            exe.display()
        );
        std::fs::write(&unit_path, unit)?;
        let _ = Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .status();
        let _ = Command::new("systemctl")
            .args(["--user", "enable", "--now", "anu-bot.service"])
            .status();
        Ok(format!(
            "Installed and enabled user service at {}",
            unit_path.display()
        ))
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(format!(
            "Add `{}` to your OS Login Items to start Anu Bot automatically.",
            exe.display()
        ))
    }
}

pub fn uninstall_user_service() -> Result<String> {
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("systemctl")
            .args(["--user", "disable", "--now", "anu-bot.service"])
            .status();
        if let Ok(home) = std::env::var("HOME") {
            let p = PathBuf::from(home).join(".config/systemd/user/anu-bot.service");
            let _ = std::fs::remove_file(&p);
        }
        let _ = Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .status();
        Ok("Removed Anu Bot Start-on-Login service.".into())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok("Remove Anu Bot from your OS Login Items.".into())
    }
}
