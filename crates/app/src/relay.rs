//! Only the invitation relay may be reached through a tunnel. The owner's UI,
//! vault, channel APIs and workspace remain on a separate loopback listener.
use anyhow::{Context, Result, bail, ensure};
use hub::{db::HubDb, pair::RelaySink, service::HubService, state::HubState};
use protocol::PairingBundle;
use std::{path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::TcpListener,
    process::{Child, Command},
};
use tokio_util::sync::CancellationToken;
use url::Url;
use uuid::Uuid;

pub fn tunnel_path() -> PathBuf {
    std::env::current_exe()
        .unwrap_or_default()
        .with_file_name("cloudflared")
}

fn quick_host(host: &str) -> bool {
    host.strip_suffix(".trycloudflare.com").is_some_and(|name| {
        !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    })
}

pub fn check_origin(raw: &str, trusted: Option<&str>) -> Result<()> {
    let url = Url::parse(raw)?;
    ensure!(
        url.origin().ascii_serialization() == raw && url.path() == "/",
        "The invite must contain a bare relay origin."
    );
    let local = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some_and(|p| p >= 1024);
    let online = url.scheme() == "https"
        && ((url.port().is_none() && url.host_str().is_some_and(quick_host))
            || trusted == Some(raw));
    ensure!(
        local || online,
        "Use a Navi invite from a known relay. Custom HTTPS relays require NAVI_RELAY_ORIGIN."
    );
    Ok(())
}

pub fn validate(bundle: &PairingBundle) -> Result<()> {
    ensure!(
        bundle.version == protocol::PROTOCOL_VERSION
            && bundle.token.len() == 64
            && bundle.token.bytes().all(|c| c.is_ascii_hexdigit()),
        "Invalid or unsupported invitation."
    );
    check_origin(
        &bundle.hub_url,
        std::env::var("NAVI_RELAY_ORIGIN").ok().as_deref(),
    )
}

fn quick_origin(line: &str) -> Option<String> {
    let origin = line
        .split_ascii_whitespace()
        .find(|s| s.starts_with("https://"))?
        .trim_end_matches('/');
    let host = origin.strip_prefix("https://")?;
    quick_host(host).then(|| origin.to_string())
}

async fn tunnel(local: &str) -> Result<(Child, String)> {
    let mut child = Command::new(tunnel_path())
        .args([
            "tunnel",
            "--no-autoupdate",
            "--protocol",
            "http2",
            "--url",
            local,
        ])
        .env_clear()
        .env("HOME", "/nonexistent")
        .current_dir("/")
        .envs(std::env::vars_os().filter(|(k, _)| {
            matches!(
                k.to_str(),
                Some(
                    "HTTP_PROXY"
                        | "HTTPS_PROXY"
                        | "NO_PROXY"
                        | "http_proxy"
                        | "https_proxy"
                        | "no_proxy"
                        | "SSL_CERT_FILE"
                        | "SSL_CERT_DIR"
                )
            )
        }))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("Online invites need the bundled cloudflared executable beside anu-bot.")?;
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let url = tokio::time::timeout(Duration::from_secs(35), async {
        let mut url = None;
        while let Some(line) = lines.next_line().await? {
            if let Some(origin) = quick_origin(&line) {
                url = Some(origin);
            }
            if line.contains("Registered tunnel connection")
                && let Some(origin) = url.take()
            {
                return Ok(origin);
            }
        }
        bail!("Cloudflare could not open this temporary relay. Check your network or use a self-hosted relay. No invite was created.")
    })
    .await
    .context("Could not open the temporary tunnel within 35 seconds.")??;
    tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    Ok((child, url))
}

pub struct Invitation {
    pub local: PairingBundle,
    pub guest: String,
    pub cancel: CancellationToken,
    pub state: Arc<HubState>,
    pub room: String,
}

pub async fn create(online: bool) -> Result<Invitation> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let local = format!("http://{}", listener.local_addr()?);
    let (mut tunnel, public) = if online {
        let (process, origin) = tunnel(&local).await?;
        (Some(process), origin)
    } else {
        (None, local.clone())
    };
    let state = HubState::new(
        "navi",
        public,
        HubDb::open_in_memory()?,
        Arc::new(RelaySink),
    );
    let room = format!("navi-{}", Uuid::new_v4());
    let owner = state
        .db
        .create_pairing(room.clone(), "owner".into(), 300)
        .await?;
    let guest = state.create_pairing_bundle(&room, "guest").await?.bundle;
    let cancel = state.shutdown.clone();
    let shutdown = cancel.clone();
    let app = hub::ws::build_router(state.clone());
    tokio::spawn(async move {
        tokio::select! {
            _ = shutdown.cancelled()=>{},
            _ = async {let _=axum::serve(listener,app).await;}=>{},
            _ = async {if let Some(child)=tunnel.as_mut() {let _=child.wait().await;} else {std::future::pending::<()>().await;}}=>{},
        }
        shutdown.cancel();
        if let Some(mut child) = tunnel {
            let _ = child.kill().await;
        }
    });
    Ok(Invitation {
        local: PairingBundle::new(local, owner),
        guest,
        cancel,
        state,
        room,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_origins() {
        for bad in [
            "http://example.com",
            "https://localhost",
            "https://127.0.0.1",
            "http://127.0.0.1:80",
            "https://a.trycloudflare.com.evil.invalid",
            "https://user@abc.trycloudflare.com",
            "https://a.trycloudflare.com/path",
            "https://a.trycloudflare.com?query",
            "https://a.trycloudflare.com:3333",
        ] {
            assert!(check_origin(bad, None).is_err(), "{bad}");
        }
        check_origin("http://127.0.0.1:7338", None).unwrap();
        check_origin("https://relay.example", Some("https://relay.example")).unwrap();
        let origin = quick_origin("INF |  https://bright-calm-sky.trycloudflare.com   |").unwrap();
        check_origin(&origin, None).unwrap();
    }
}
