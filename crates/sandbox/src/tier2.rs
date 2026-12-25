//! Tier 2 Pooled Rootless Browser & Desktop Container Manager (Podman or Docker):
//! - Plain Playwright 1-Write / N-Read profile leases via HTTP RPC to `services/browser-driver`
//! - Domain-pinned Vault blind-fill (plaintext secret NEVER enters LLM context)
//! - Lazy X11/noVNC activation (only starts when watching live / taking control)
//! - Automatic `SingletonLock`/`SingletonSocket`/`SingletonCookie` lock scrubbing
//! - 10-minute idle auto-hibernate back to 0 MB RAM.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use anu_core::db::Store;
use anu_core::doctor::detect_container_engine;
use anu_core::lock::generate_random_hex;

const DEFAULT_SANDBOX_IMAGE: &str = "anu-desktop-sandbox";
const DEFAULT_SANDBOX_CONTAINER: &str = "anu-desktop-sandbox";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveViewStatus {
    pub active: bool,
    pub container_engine: Option<String>,
    pub novnc_ws_path: String,
    pub novnc_ready: bool,
    pub mode: String, // "stopped" | "watch" | "takeover"
    pub last_screenshot_b64: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone)]
pub struct Tier2Manager {
    driver_url: String,
    driver_token: Option<String>,
    profile_dir: PathBuf,
    run_dir: PathBuf,
    image_name: String,
    container_name: String,
    client: reqwest::Client,
    state: Arc<RwLock<LiveViewStatus>>,
    last_activity: Arc<RwLock<Instant>>,
    idle_hibernate_after: Duration,
    lifecycle_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Tier2Manager {
    pub fn new(data_dir: &Path) -> Self {
        let profile_dir = data_dir.join("browser-profile");
        let run_dir = data_dir.join("tier2-run");
        let _ = std::fs::create_dir_all(&profile_dir);
        let _ = std::fs::create_dir_all(&run_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&run_dir, std::fs::Permissions::from_mode(0o700));
        }

        let engine = detect_container_engine().map(str::to_string);
        let status = LiveViewStatus {
            active: false,
            container_engine: engine,
            novnc_ws_path: "/api/sandbox/novnc".into(),
            novnc_ready: false,
            mode: "stopped".into(),
            last_screenshot_b64: None,
            message: None,
        };
        let env_token = std::env::var("BROWSER_DRIVER_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        // If user points ANU_BROWSER_DRIVER_URL at an external driver without a token, respect None;
        // otherwise generate a per-session secret token for our auto-spawned container.
        let external_driver = std::env::var("ANU_BROWSER_DRIVER_URL").is_ok();
        let driver_token = match env_token {
            Some(t) => Some(t),
            None if external_driver => None,
            None => Some(generate_random_hex(24)),
        };

        Self {
            driver_url: std::env::var("ANU_BROWSER_DRIVER_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:9229".into()),
            driver_token,
            profile_dir,
            run_dir,
            image_name: std::env::var("ANU_SANDBOX_IMAGE")
                .unwrap_or_else(|_| DEFAULT_SANDBOX_IMAGE.into()),
            container_name: std::env::var("ANU_SANDBOX_CONTAINER")
                .unwrap_or_else(|_| DEFAULT_SANDBOX_CONTAINER.into()),
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            state: Arc::new(RwLock::new(status)),
            last_activity: Arc::new(RwLock::new(Instant::now())),
            idle_hibernate_after: Duration::from_secs(600),
            lifecycle_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    pub fn driver_url(&self) -> &str {
        &self.driver_url
    }

    pub fn profile_dir(&self) -> &Path {
        &self.profile_dir
    }

    /// Host path to the container's lazy noVNC Unix domain socket (`<data_dir>/tier2-run/novnc.sock`).
    pub fn novnc_socket_path(&self) -> PathBuf {
        self.run_dir.join("novnc.sock")
    }

    /// True if either the local noVNC Unix socket exists or `ANU_NOVNC_TARGET` is configured.
    pub fn is_novnc_ready(&self) -> bool {
        if std::env::var("ANU_NOVNC_TARGET")
            .ok()
            .is_some_and(|s| !s.trim().is_empty())
        {
            return true;
        }
        self.novnc_socket_path().exists()
    }

    /// Ensures the Tier 2 `browser-driver` container is running (auto-spawning rootless Podman/Docker
    /// when needed), and optionally activates the lazy X11/noVNC desktop stack inside it.
    pub async fn ensure_container_running(&self, interactive_desktop: bool) -> Result<()> {
        let _guard = self.lifecycle_lock.lock().await;
        *self.last_activity.write().unwrap() = Instant::now();

        let already_healthy = self.health().await.is_ok();
        if !already_healthy {
            let engine = detect_container_engine().ok_or_else(|| {
                anyhow::anyhow!(
                    "Neither Podman nor Docker is installed. Install Podman to use the private Browser & Desktop Engine."
                )
            })?;

            // Verify image is built locally before trying to run.
            let img_ok = Command::new(engine)
                .args(["image", "inspect", &self.image_name])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await
                .is_ok_and(|s| s.success());
            if !img_ok {
                anyhow::bail!(
                    "Browser sandbox image '{}' is not built yet. Build it once with:\n  {} build -f docker/desktop-sandbox/Containerfile -t {} .",
                    self.image_name,
                    engine,
                    self.image_name
                );
            }

            // Always scrub stale Chromium profile locks and stale container/socket before launching.
            let _ = self.scrub_stale_locks();
            let _ = std::fs::remove_file(self.novnc_socket_path());
            let _ = Command::new(engine)
                .args(["rm", "-f", &self.container_name])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;

            let driver_port = url::Url::parse(&self.driver_url)
                .ok()
                .and_then(|u| u.port())
                .unwrap_or(9229);

            let mut cmd = Command::new(engine);
            cmd.args([
                "run",
                "-d",
                "--rm",
                "--name",
                &self.container_name,
                "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "--memory=2g",
                "--cpus=2",
                "--shm-size=1g",
            ]);
            if engine == "podman" {
                // Map host UID/GID directly to container user `anu` (10001) so profile & novnc.sock stay private (0600).
                cmd.arg("--userns=keep-id:uid=10001,gid=10001");
            }
            cmd.args([
                "-p",
                &format!("127.0.0.1:{driver_port}:9229"),
                "-e",
                "HOST=0.0.0.0",
                "-e",
                "PORT=9229",
                "-e",
                "NOVNC_SOCKET=/tmp/anu-run/novnc.sock",
                "-e",
                if engine == "podman" {
                    "NOVNC_SOCKET_MODE=0600"
                } else {
                    "NOVNC_SOCKET_MODE=0660"
                },
                "-e",
                if interactive_desktop {
                    "BROWSER_HEADLESS=false"
                } else {
                    "BROWSER_HEADLESS=true"
                },
            ]);
            if let Some(ref tok) = self.driver_token {
                cmd.args(["-e", &format!("BROWSER_DRIVER_TOKEN={tok}")]);
            }
            cmd.args([
                "-v",
                &format!("{}:/data/profile:rw", self.profile_dir.display()),
                "-v",
                &format!("{}:/tmp/anu-run:rw", self.run_dir.display()),
                &self.image_name,
            ]);

            let out = cmd
                .output()
                .await
                .with_context(|| format!("failed to launch {engine} container"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                anyhow::bail!(
                    "failed to start Tier 2 container via {engine}: {}",
                    err.trim()
                );
            }

            // Wait up to 12 seconds for browser-driver HTTP /health to come online.
            let mut ready = false;
            for _ in 0..40 {
                if self.health().await.is_ok() {
                    ready = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            if !ready {
                anyhow::bail!(
                    "Tier 2 container started but browser-driver did not answer /health on {} within 12s",
                    self.driver_url
                );
            }
            self.state.write().unwrap().container_engine = Some(engine.to_string());
        }

        if interactive_desktop && !self.is_novnc_ready() {
            let _ = self.start_lazy_desktop_locked().await;
        }
        self.state.write().unwrap().novnc_ready = self.is_novnc_ready();
        Ok(())
    }

    async fn start_lazy_desktop_locked(&self) -> Result<()> {
        let Some(engine) = detect_container_engine() else {
            return Ok(());
        };
        let out = Command::new(engine)
            .args([
                "exec",
                &self.container_name,
                "/usr/local/bin/start-desktop.sh",
            ])
            .output()
            .await
            .context("failed to exec start-desktop.sh in Tier 2 container")?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            anyhow::bail!("start-desktop.sh failed: {}", stderr.trim());
        }
        Ok(())
    }

    /// Gracefully flushes Chromium cookies via `/shutdown` and stops the Tier 2 container back to 0 MB RAM.
    pub async fn stop_container(&self) -> Result<()> {
        let _guard = self.lifecycle_lock.lock().await;
        let _ = self
            .post_driver("/shutdown", &serde_json::json!({}))
            .timeout(Duration::from_secs(6))
            .send()
            .await;

        if let Some(engine) = detect_container_engine() {
            let _ = Command::new(engine)
                .args(["stop", "-t", "6", &self.container_name])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
            let _ = Command::new(engine)
                .args(["rm", "-f", &self.container_name])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
        let _ = std::fs::remove_file(self.novnc_socket_path());
        self.set_live_view_mode("stop");
        Ok(())
    }

    /// Async Live View mode switcher that actually starts/stops the Tier 2 container & lazy noVNC stack.
    pub async fn set_live_view_mode_async(&self, mode: &str) -> Result<LiveViewStatus> {
        match mode {
            "watch" | "takeover" => {
                self.ensure_container_running(true).await?;
                Ok(self.set_live_view_mode(mode))
            }
            _ => {
                self.stop_container().await?;
                Ok(self.live_view_status())
            }
        }
    }

    fn post_driver(&self, path: &str, body: &serde_json::Value) -> reqwest::RequestBuilder {
        let mut req = self
            .client
            .post(format!("{}{}", self.driver_url.trim_end_matches('/'), path))
            .json(body);
        if let Some(ref tok) = self.driver_token {
            req = req.bearer_auth(tok);
        }
        req
    }

    /// Checks whether the browser-driver HTTP endpoint is alive and reachable.
    pub async fn health(&self) -> Result<serde_json::Value> {
        let resp = self
            .client
            .get(format!("{}/health", self.driver_url.trim_end_matches('/')))
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .context("browser-driver is not reachable")?;
        if !resp.status().is_success() {
            anyhow::bail!("browser-driver health returned HTTP {}", resp.status().as_u16());
        }
        Ok(resp.json().await?)
    }

    /// Acquires a read or write profile lease (`"read"` or `"write"`), auto-spawning the Tier 2
    /// container if `browser-driver` is not already running.
    pub async fn acquire_lease(&self, mode: &str, owner: &str, ttl_secs: u64) -> Result<String> {
        *self.last_activity.write().unwrap() = Instant::now();
        if self.health().await.is_err() {
            self.ensure_container_running(false).await?;
        }
        let resp = self
            .post_driver(
                "/lease/acquire",
                &serde_json::json!({
                    "mode": mode,
                    "owner": owner,
                    "ttl_secs": ttl_secs
                }),
            )
            .send()
            .await
            .context("browser-driver unreachable — start Browser & Desktop Engine in Live View or Add-ons")?;
        let status = resp.status();
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        if !status.is_success() {
            let msg = val["message"].as_str().unwrap_or("lease acquisition failed");
            anyhow::bail!("browser-driver lease error (HTTP {}): {msg}", status.as_u16());
        }
        val["lease_id"]
            .as_str()
            .map(str::to_string)
            .context("browser-driver response missing lease_id")
    }

    /// Releases an active lease so other tasks can use the browser profile.
    pub async fn release_lease(&self, lease_id: &str) -> Result<()> {
        let _ = self
            .post_driver("/lease/release", &serde_json::json!({ "lease_id": lease_id }))
            .send()
            .await;
        Ok(())
    }

    /// Navigates the leased page to `url` and returns title/final URL.
    pub async fn navigate(&self, lease_id: &str, url: &str) -> Result<serde_json::Value> {
        *self.last_activity.write().unwrap() = Instant::now();
        let resp = self
            .post_driver(
                "/browser/navigate",
                &serde_json::json!({ "lease_id": lease_id, "url": url }),
            )
            .send()
            .await
            .context("browser navigate failed")?;
        let status = resp.status();
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        if !status.is_success() {
            let msg = val["message"].as_str().unwrap_or("navigate failed");
            anyhow::bail!("browser navigate rejected (HTTP {}): {msg}", status.as_u16());
        }
        Ok(val)
    }

    /// Captures the AI accessibility tree snapshot for the leased page.
    pub async fn snapshot(&self, lease_id: &str) -> Result<serde_json::Value> {
        *self.last_activity.write().unwrap() = Instant::now();
        let resp = self
            .post_driver("/browser/snapshot", &serde_json::json!({ "lease_id": lease_id }))
            .send()
            .await
            .context("browser snapshot failed")?;
        let status = resp.status();
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        if !status.is_success() {
            let msg = val["message"].as_str().unwrap_or("snapshot failed");
            anyhow::bail!("browser snapshot error (HTTP {}): {msg}", status.as_u16());
        }
        Ok(val)
    }

    /// Executes a browser interaction (`click`, `type`, `press`, `scroll`) on a leased page.
    pub async fn act(&self, lease_id: &str, payload: serde_json::Value) -> Result<serde_json::Value> {
        *self.last_activity.write().unwrap() = Instant::now();
        let mut body = payload.as_object().cloned().unwrap_or_default();
        body.insert("lease_id".into(), serde_json::Value::String(lease_id.to_string()));
        let resp = self
            .post_driver("/browser/act", &serde_json::Value::Object(body))
            .send()
            .await
            .context("browser act failed")?;
        let status = resp.status();
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        if !status.is_success() {
            let msg = val["message"].as_str().unwrap_or("browser action failed");
            anyhow::bail!("browser act error (HTTP {}): {msg}", status.as_u16());
        }
        Ok(val)
    }

    /// Captures a JPEG screenshot and stores it in `LiveViewStatus::last_screenshot_b64`.
    pub async fn screenshot(&self, lease_id: &str) -> Result<serde_json::Value> {
        *self.last_activity.write().unwrap() = Instant::now();
        let resp = self
            .post_driver("/browser/screenshot", &serde_json::json!({ "lease_id": lease_id }))
            .send()
            .await
            .context("browser screenshot failed")?;
        let status = resp.status();
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        if !status.is_success() {
            let msg = val["message"].as_str().unwrap_or("screenshot failed");
            anyhow::bail!("browser screenshot error (HTTP {}): {msg}", status.as_u16());
        }
        if let Some(b64) = val.get("image_base64").and_then(|v| v.as_str()) {
            self.state.write().unwrap().last_screenshot_b64 = Some(b64.to_string());
        }
        Ok(val)
    }

    pub fn live_view_status(&self) -> LiveViewStatus {
        let mut st = self.state.read().unwrap().clone();
        st.novnc_ready = self.is_novnc_ready();
        st
    }

    pub fn set_live_view_mode(&self, mode: &str) -> LiveViewStatus {
        *self.last_activity.write().unwrap() = Instant::now();
        let novnc_ready = self.is_novnc_ready();
        let mut st = self.state.write().unwrap();
        st.novnc_ready = novnc_ready;
        match mode {
            "watch" => {
                st.active = true;
                st.mode = "watch".into();
                st.message = Some("Watching browser session (read-only).".into());
            }
            "takeover" => {
                st.active = true;
                st.mode = "takeover".into();
                st.message = Some("You have live keyboard & mouse control.".into());
            }
            _ => {
                st.active = false;
                st.novnc_ready = false;
                st.mode = "stopped".into();
                st.message = Some("Browser & Desktop engine hibernated (0 MB RAM).".into());
            }
        }
        st.clone()
    }

    /// Scrubs stale Chromium lock files so crashes/hibernations never wedge future launches.
    pub fn scrub_stale_locks(&self) -> usize {
        scrub_stale_chromium_locks(&self.profile_dir)
    }

    /// Gracefully hibernates Tier 2 after 10 minutes of inactivity.
    pub async fn hibernate_if_idle(&self) -> bool {
        let idle = self.last_activity.read().unwrap().elapsed();
        let active = self.state.read().unwrap().active;
        if !active || idle < self.idle_hibernate_after {
            return false;
        }
        let _ = self.stop_container().await;
        true
    }

    /// Performs domain-pinned Vault blind-fill directly into `services/browser-driver`
    /// so the plaintext password never enters LLM chat history or logs.
    pub async fn blind_fill_from_vault(
        &self,
        store: &Store,
        vault_id: &str,
        lease_id: &str,
        page_url: &str,
        selector: &str,
        expected_domain: &str,
    ) -> Result<()> {
        *self.last_activity.write().unwrap() = Instant::now();
        let (_username, secret) = store.decrypt_vault_for_domain(vault_id, page_url)?;
        let resp = self
            .post_driver(
                "/browser/blind-fill",
                &serde_json::json!({
                    "lease_id": lease_id,
                    "selector": selector,
                    "secret_value": secret,
                    "expected_domain": expected_domain
                }),
            )
            .send()
            .await
            .context("browser-driver unreachable for blind-fill")?;
        if !resp.status().is_success() {
            anyhow::bail!("browser blind-fill rejected with HTTP {}", resp.status().as_u16());
        }
        Ok(())
    }
}

/// Removes Chromium's `SingletonLock`, `SingletonSocket`, and `SingletonCookie` from a profile dir.
pub fn scrub_stale_chromium_locks(profile_dir: &Path) -> usize {
    let mut removed = 0;
    for name in ["SingletonLock", "SingletonSocket", "SingletonCookie"] {
        let p = profile_dir.join(name);
        if (p.exists() || p.symlink_metadata().is_ok()) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_scrubber_clears_stale_chrome_locks() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("SingletonLock"), "stale").unwrap();
        std::fs::write(dir.path().join("SingletonCookie"), "stale").unwrap();
        std::fs::write(dir.path().join("Preferences"), "{}").unwrap();

        let removed = scrub_stale_chromium_locks(dir.path());
        assert_eq!(removed, 2);
        assert!(!dir.path().join("SingletonLock").exists());
        assert!(dir.path().join("Preferences").exists());
    }
}
