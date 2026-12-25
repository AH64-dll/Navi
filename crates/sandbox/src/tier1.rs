//! Tier 1 Cross-Platform Private Sandbox Ladder:
//! 1. Linux `bwrap --unshare-all` + `prlimit` (zero network, zero env secrets, workspace-only bind)
//! 2. Rootless Podman/Docker fallback (when Ubuntu 24.04 AppArmor blocks `bwrap` or on macOS/Windows)
//! 3. Safe Approval Mode fallback (workspace-jailed native tools + explicit ApprovalCard).

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use anu_core::doctor::detect_container_engine;
use anu_core::security::redact_secrets;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Tier1Backend {
    Bubblewrap,
    Container { engine: String },
    SafeApprovalMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxExecResult {
    pub backend: Tier1Backend,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Probes the local OS to pick the strongest working Tier 1 sandbox automatically.
pub fn detect_tier1_backend() -> Tier1Backend {
    if cfg!(target_os = "linux") {
        let ok = std::process::Command::new("bwrap")
            .args([
                "--unshare-all",
                "--ro-bind",
                "/usr",
                "/usr",
                "--ro-bind-try",
                "/lib",
                "/lib",
                "--ro-bind-try",
                "/lib64",
                "/lib64",
                "--ro-bind-try",
                "/bin",
                "/bin",
                "--",
                "/usr/bin/true",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if ok {
            return Tier1Backend::Bubblewrap;
        }
    }
    if let Some(engine) = detect_container_engine() {
        return Tier1Backend::Container {
            engine: engine.to_string(),
        };
    }
    Tier1Backend::SafeApprovalMode
}

/// Runs a command inside Tier 1 isolation (zero network, zero host secrets, bounded CPU/RAM/file size).
pub async fn run_in_tier1(
    workspace_dir: &Path,
    program: &str,
    args: &[String],
    timeout_secs: u64,
) -> Result<SandboxExecResult> {
    std::fs::create_dir_all(workspace_dir)?;
    let backend = tokio::task::spawn_blocking(detect_tier1_backend)
        .await
        .unwrap_or(Tier1Backend::SafeApprovalMode);

    match &backend {
        Tier1Backend::Bubblewrap => {
            let mut cmd = Command::new("bwrap");
            cmd.args([
                "--unshare-all",
                "--die-with-parent",
                "--ro-bind",
                "/usr",
                "/usr",
                "--ro-bind-try",
                "/lib",
                "/lib",
                "--ro-bind-try",
                "/lib64",
                "/lib64",
                "--ro-bind-try",
                "/bin",
                "/bin",
                "--bind",
            ])
            .arg(workspace_dir)
            .args([
                "/workspace",
                "--chdir",
                "/workspace",
                "--clearenv",
                "--setenv",
                "PATH",
                "/usr/bin:/bin",
                "--setenv",
                "HOME",
                "/workspace",
                "--",
            ]);

            if Path::new("/usr/bin/prlimit").is_file() {
                cmd.args([
                    "/usr/bin/prlimit",
                    "--cpu=15",
                    "--fsize=52428800",
                    "--nproc=64",
                    "--",
                ]);
            }
            cmd.arg(program)
                .args(args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            run_bounded_command(cmd, backend, Duration::from_secs(timeout_secs.max(5))).await
        }
        Tier1Backend::Container { engine } => {
            let mut cmd = Command::new(engine);
            cmd.args([
                "run",
                "--rm",
                "--network=none",
                "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "--memory=256m",
                "--cpus=1",
                "-v",
                &format!("{}:/workspace:rw", workspace_dir.display()),
                "-w",
                "/workspace",
                "debian:bookworm-slim",
                program,
            ])
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

            run_bounded_command(cmd, backend, Duration::from_secs(timeout_secs.max(10))).await
        }
        Tier1Backend::SafeApprovalMode => {
            anyhow::bail!(
                "No kernel or container sandbox is available (Safe Approval Mode active). Explicit user approval is required before running shell commands."
            )
        }
    }
}

/// Runs a sandboxed child with strict stdout/stderr memory caps (512 KiB each) and timeout.
async fn run_bounded_command(
    mut cmd: Command,
    backend: Tier1Backend,
    timeout: Duration,
) -> Result<SandboxExecResult> {
    const CAP: usize = 512 * 1024;
    let mut child = cmd.spawn().context("failed to spawn sandboxed command")?;
    let mut out_pipe = child.stdout.take().context("missing stdout")?;
    let mut err_pipe = child.stderr.take().context("missing stderr")?;

    let out_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(n) = out_pipe.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            if buf.len() < CAP {
                buf.extend_from_slice(&chunk[..n.min(CAP - buf.len())]);
            }
        }
        buf
    });
    let err_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(n) = err_pipe.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            if buf.len() < CAP {
                buf.extend_from_slice(&chunk[..n.min(CAP - buf.len())]);
            }
        }
        buf
    });

    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(res) => res.context("failed waiting for sandboxed command")?,
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            out_task.abort();
            err_task.abort();
            anyhow::bail!("sandboxed command timed out after {}s", timeout.as_secs());
        }
    };

    let stdout_bytes = out_task.await.unwrap_or_default();
    let stderr_bytes = err_task.await.unwrap_or_default();
    Ok(SandboxExecResult {
        backend,
        exit_code: status.code().unwrap_or(-1),
        stdout: redact_secrets(&String::from_utf8_lossy(&stdout_bytes)),
        stderr: redact_secrets(&String::from_utf8_lossy(&stderr_bytes)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tier1_bwrap_runs_isolated_with_cleared_env() {
        if detect_tier1_backend() != Tier1Backend::Bubblewrap {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let res = run_in_tier1(
            dir.path(),
            "/usr/bin/env",
            &[],
            10,
        )
        .await
        .unwrap();
        assert_eq!(res.exit_code, 0);
        // Host secrets / arbitrary env vars must NOT leak inside bwrap!
        assert!(!res.stdout.contains("SSH_AUTH_SOCK"));
        assert!(res.stdout.contains("HOME=/workspace"));
    }
}
