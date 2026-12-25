//! Hardened OS process-group subprocess supervisor for Mode B legal AI harnesses.
//! Guarantees: zero zombie/orphan child trees, no hanging interactive prompts,
//! 30s first-byte/activity guard, 5m hard cap, and instant `/stop` cancellation.

use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub struct SupervisedRunSpec {
    pub binary: String,
    pub args: Vec<String>,
    pub stdin_payload: Option<String>,
    pub cwd: Option<std::path::PathBuf>,
    pub first_byte_timeout: Duration,
    pub hard_timeout: Duration,
}

#[derive(Debug, Clone)]
pub struct SupervisedOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub latency_ms: u64,
}

pub async fn run_supervised_cli(
    spec: &SupervisedRunSpec,
    cancel: CancellationToken,
) -> Result<SupervisedOutput> {
    let started = Instant::now();
    let mut cmd = Command::new(&spec.binary);
    cmd.args(&spec.args)
        .env("CI", "1")
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if spec.stdin_payload.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    if let Some(ref dir) = spec.cwd {
        cmd.current_dir(dir);
    }

    #[cfg(unix)]
    {
        // Put child in its own process group so cancel/timeout kills grandchildren too.
        cmd.process_group(0);
    }

    let mut child = cmd
        .spawn()
        .with_context(|| format!("failed to start '{}'", spec.binary))?;
    let pid = child.id();

    let mut stdout_pipe = child.stdout.take().context("missing stdout pipe")?;
    let mut stderr_pipe = child.stderr.take().context("missing stderr pipe")?;
    let saw_first_byte = Arc::new(AtomicBool::new(false));

    // Spawn stdout & stderr readers BEFORE writing stdin so large (>64 KiB) payloads never deadlock.
    let saw_out = saw_first_byte.clone();
    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match stdout_pipe.read(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => {
                    saw_out.store(true, Ordering::Release);
                    if buf.len() < 2 * 1024 * 1024 {
                        let take = n.min(2 * 1024 * 1024 - buf.len());
                        buf.extend_from_slice(&chunk[..take]);
                    }
                }
                Err(_) => break,
            }
        }
        buf
    });

    let saw_err = saw_first_byte.clone();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match stderr_pipe.read(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => {
                    saw_err.store(true, Ordering::Release);
                    if buf.len() < 512 * 1024 {
                        let take = n.min(512 * 1024 - buf.len());
                        buf.extend_from_slice(&chunk[..take]);
                    }
                }
                Err(_) => break,
            }
        }
        buf
    });

    let stdin_task = if let (Some(payload), Some(mut stdin)) =
        (spec.stdin_payload.clone(), child.stdin.take())
    {
        Some(tokio::spawn(async move {
            let _ = stdin.write_all(payload.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }))
    } else {
        None
    };

    let hard_sleep = tokio::time::sleep(spec.hard_timeout);
    tokio::pin!(hard_sleep);
    let first_sleep = tokio::time::sleep(spec.first_byte_timeout);
    tokio::pin!(first_sleep);

    let mut first_checked = false;
    let status = loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                kill_process_tree_async(pid).await;
                let _ = child.kill().await;
                let _ = child.wait().await;
                stdout_task.abort();
                stderr_task.abort();
                if let Some(t) = stdin_task { t.abort(); }
                anyhow::bail!("cancelled by user");
            }
            _ = &mut hard_sleep => {
                kill_process_tree_async(pid).await;
                let _ = child.kill().await;
                let _ = child.wait().await;
                stdout_task.abort();
                stderr_task.abort();
                if let Some(t) = stdin_task { t.abort(); }
                anyhow::bail!(
                    "'{}' exceeded hard timeout ({}s) and was terminated cleanly",
                    spec.binary,
                    spec.hard_timeout.as_secs()
                );
            }
            _ = &mut first_sleep, if !first_checked => {
                first_checked = true;
                // Only fail fast if ZERO bytes were emitted on stdout/stderr.
                if saw_first_byte.load(Ordering::Acquire) || stdout_task.is_finished() {
                    continue;
                }
                if let Ok(Some(st)) = child.try_wait() {
                    break st;
                }
                if spec.first_byte_timeout <= spec.hard_timeout {
                    kill_process_tree_async(pid).await;
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    stdout_task.abort();
                    stderr_task.abort();
                    if let Some(t) = stdin_task { t.abort(); }
                    anyhow::bail!(
                        "'{}' produced no response within {}s (it may be waiting for sign-in or hung)",
                        spec.binary,
                        spec.first_byte_timeout.as_secs()
                    );
                }
            }
            res = child.wait() => {
                break res.context("failed waiting for subprocess")?;
            }
        }
    };

    if let Some(t) = stdin_task {
        let _ = t.await;
    }
    let stdout_bytes = stdout_task.await.unwrap_or_default();
    let stderr_bytes = stderr_task.await.unwrap_or_default();

    Ok(SupervisedOutput {
        stdout: strip_ansi_codes(&String::from_utf8_lossy(&stdout_bytes)),
        stderr: strip_ansi_codes(&String::from_utf8_lossy(&stderr_bytes)),
        exit_code: status.code().unwrap_or(-1),
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

/// Async non-blocking process-group kill so we never block a Tokio worker thread.
async fn kill_process_tree_async(pid: Option<u32>) {
    let _ = tokio::task::spawn_blocking(move || kill_process_tree(pid)).await;
}

/// Kills the entire process group on Unix so no orphan grandchild processes survive.
pub fn kill_process_tree(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

pub fn strip_ansi_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some(&'[') => {
                    chars.next();
                    for next_c in chars.by_ref() {
                        if ('@'..='~').contains(&next_c) {
                            break;
                        }
                    }
                }
                Some(&']') => {
                    // OSC sequence terminated by BEL (\x07) or ST (\x1b\\)
                    chars.next();
                    while let Some(next_c) = chars.next() {
                        if next_c == '\x07' {
                            break;
                        }
                        if next_c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => out.push(c),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Quick helper to resolve an executable binary from PATH or common user install locations.
pub fn resolve_binary_path(name: &str) -> Option<String> {
    if is_executable_file(Path::new(name)) {
        return Some(name.to_string());
    }
    let home = std::env::var("HOME").ok();
    let mut candidates = Vec::new();
    if let Some(ref h) = home {
        candidates.push(format!("{h}/.opencode/bin/{name}"));
        candidates.push(format!("{h}/.local/bin/{name}"));
        candidates.push(format!("{h}/.cargo/bin/{name}"));
        candidates.push(format!("{h}/.npm-global/bin/{name}"));
    }
    candidates.push(format!("/opt/homebrew/bin/{name}"));
    candidates.push(format!("/usr/local/bin/{name}"));
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            candidates.push(dir.join(name).to_string_lossy().into_owned());
            #[cfg(windows)]
            {
                for ext in [".exe", ".cmd", ".bat"] {
                    candidates.push(
                        dir.join(format!("{name}{ext}"))
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
            }
        }
    }
    candidates
        .into_iter()
        .find(|p| is_executable_file(Path::new(p)))
}

fn is_executable_file(p: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(p) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hung_subprocess_is_killed_cleanly_on_timeout() {
        let spec = SupervisedRunSpec {
            binary: "sh".into(),
            args: vec!["-c".into(), "sleep 30".into()],
            stdin_payload: None,
            cwd: None,
            first_byte_timeout: Duration::from_millis(250),
            hard_timeout: Duration::from_secs(2),
        };
        let started = Instant::now();
        let res = run_supervised_cli(&spec, CancellationToken::new()).await;
        assert!(res.is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn cancel_token_aborts_subprocess_immediately() {
        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            cancel_clone.cancel();
        });
        let spec = SupervisedRunSpec {
            binary: "sh".into(),
            args: vec!["-c".into(), "sleep 30".into()],
            stdin_payload: None,
            cwd: None,
            first_byte_timeout: Duration::from_secs(10),
            hard_timeout: Duration::from_secs(30),
        };
        let started = Instant::now();
        let res = run_supervised_cli(&spec, cancel).await;
        assert!(res.is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn streaming_subprocess_survives_past_first_byte_timeout() {
        let spec = SupervisedRunSpec {
            binary: "sh".into(),
            args: vec!["-c".into(), "echo first; sleep 0.4; echo done".into()],
            stdin_payload: None,
            cwd: None,
            first_byte_timeout: Duration::from_millis(150),
            hard_timeout: Duration::from_secs(3),
        };
        let out = run_supervised_cli(&spec, CancellationToken::new())
            .await
            .expect("process that emitted bytes before first_byte_timeout must not be killed");
        assert_eq!(out.exit_code, 0);
        assert!(out.stdout.contains("done"));
    }
}
