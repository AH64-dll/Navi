//! Single-instance kernel file lock (`flock`) and atomic local discovery state.
//! Prevents two copies of `anu-bot` from corrupting SQLite, triggering Telegram
//! `409 Conflict`, or triggering WhatsApp `401 Logged Out`.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use fs2::FileExt;
use rand::Rng;
use serde::{Deserialize, Serialize};

/// Kernel-held exclusive lock on `<data_dir>/anu.lock`. Released automatically by OS on exit/crash.
pub struct InstanceLock {
    _file: File,
    pub lock_path: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeStateFile {
    pub pid: u32,
    pub port: u16,
    pub mcp_token: String,
    pub csrf_token: String,
    pub version: String,
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("ANU_BOT_DATA_DIR")
        && !custom.trim().is_empty()
    {
        return PathBuf::from(custom);
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("anu-bot")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".anu-bot")
    } else {
        std::env::temp_dir().join("anu-bot")
    }
}

/// Acquires the exclusive lock on `<data_dir>/anu.lock`.
/// Returns `Ok(None)` if another Anu Bot instance already owns the directory.
pub fn try_acquire_instance_lock(data_dir: &Path) -> Result<Option<InstanceLock>> {
    std::fs::create_dir_all(data_dir)
        .with_context(|| format!("failed to create data dir {}", data_dir.display()))?;
    let lock_path = data_dir.join("anu.lock");
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .with_context(|| format!("failed to open {}", lock_path.display()))?;

    match file.try_lock_exclusive() {
        Ok(()) => Ok(Some(InstanceLock {
            _file: file,
            lock_path,
        })),
        Err(e) if is_would_block(&e) => Ok(None),
        Err(e) => Err(e).context("failed to acquire anu.lock"),
    }
}

/// Atomically writes `runtime.state` (`0600` on Unix) so CLI shims & Doctor can inspect running state.
pub fn write_runtime_state_atomic(data_dir: &Path, state: &RuntimeStateFile) -> Result<PathBuf> {
    std::fs::create_dir_all(data_dir)?;
    let target = data_dir.join("runtime.state");
    let tmp = data_dir.join(format!("runtime.state.{}.tmp", std::process::id()));
    let json = serde_json::to_vec_pretty(state)?;

    write_file_private(&tmp, &json)?;
    std::fs::rename(&tmp, &target)?;
    Ok(target)
}

/// Writes bytes to a file created directly with mode 0600 on Unix (no world-readable window).
pub fn write_file_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}

pub fn read_runtime_state(data_dir: &Path) -> Result<RuntimeStateFile> {
    let raw = std::fs::read_to_string(data_dir.join("runtime.state"))?;
    serde_json::from_str(&raw).context("invalid runtime.state JSON")
}

pub fn generate_random_hex(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn is_would_block(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::PermissionDenied
    ) || e.raw_os_error() == Some(33)
        || e.raw_os_error() == Some(32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_instance_lock_is_rejected_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let first = try_acquire_instance_lock(dir.path()).unwrap();
        assert!(first.is_some());
        let second = try_acquire_instance_lock(dir.path()).unwrap();
        assert!(second.is_none(), "second instance must not acquire lock");
        drop(first);
        let third = try_acquire_instance_lock(dir.path()).unwrap();
        assert!(third.is_some(), "lock must release cleanly on drop");
    }
}
