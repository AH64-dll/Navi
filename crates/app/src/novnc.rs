//! Authenticated Live View noVNC WebSocket + HTTP asset proxy and snapshot endpoint.
//! Bridges browser WebSocket frames from `/api/sandbox/novnc` directly to the Tier 2 container's
//! private Unix socket (`<data_dir>/tier2-run/novnc.sock`) or an explicit `ANU_NOVNC_TARGET` TCP address.

use std::path::Path;

use axum::extract::ws::{Message as AxumMsg, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message as TungMsg;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use crate::state::AppState;

const MAX_ASSET_BYTES: usize = 4 * 1024 * 1024;

/// `GET /api/sandbox/novnc` — Upgrades the browser connection to WebSocket and bridges RFB traffic
/// directly into the Tier 2 container's `websockify` Unix socket.
pub async fn proxy_novnc_ws(
    State(state): State<AppState>,
    ws: WebSocketUpgrade,
) -> Response {
    let sock_path = state.tier2.novnc_socket_path();
    let tcp_override = std::env::var("ANU_NOVNC_TARGET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if tcp_override.is_none() && !sock_path.exists() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "Live View desktop is not active yet. Click Start Watch-Only or Take Control first.",
        )
            .into_response();
    }

    ws.protocols(["binary"])
        .on_upgrade(move |socket| async move {
            if let Some(addr) = tcp_override {
                match TcpStream::connect(&addr).await {
                    Ok(stream) => {
                        if let Err(e) = bridge_ws_to_stream(socket, stream).await {
                            tracing::debug!(err = %e, "noVNC TCP bridge closed");
                        }
                    }
                    Err(e) => {
                        tracing::warn!(addr = %addr, err = %e, "failed to connect to ANU_NOVNC_TARGET");
                    }
                }
            } else {
                #[cfg(unix)]
                match tokio::net::UnixStream::connect(&sock_path).await {
                    Ok(stream) => {
                        if let Err(e) = bridge_ws_to_stream(socket, stream).await {
                            tracing::debug!(err = %e, "noVNC unix socket bridge closed");
                        }
                    }
                    Err(e) => {
                        tracing::warn!(
                            path = %sock_path.display(),
                            err = %e,
                            "failed to connect to noVNC Unix socket"
                        );
                    }
                }
            }
        })
}

async fn bridge_ws_to_stream<S>(client_ws: WebSocket, upstream_io: S) -> anyhow::Result<()>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let mut req = "ws://localhost/websockify".into_client_request()?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        tokio_tungstenite::tungstenite::http::HeaderValue::from_static("binary"),
    );

    let (upstream_ws, _) = tokio_tungstenite::client_async(req, upstream_io).await?;
    let (mut c_tx, mut c_rx) = client_ws.split();
    let (mut u_tx, mut u_rx) = upstream_ws.split();

    let c2u = async {
        while let Some(Ok(msg)) = c_rx.next().await {
            let mapped = match msg {
                AxumMsg::Binary(b) => TungMsg::Binary(b),
                AxumMsg::Text(t) => TungMsg::Text(t.as_str().into()),
                AxumMsg::Ping(p) => TungMsg::Ping(p),
                AxumMsg::Pong(p) => TungMsg::Pong(p),
                AxumMsg::Close(_) => {
                    let _ = u_tx.close().await;
                    break;
                }
            };
            if u_tx.send(mapped).await.is_err() {
                break;
            }
        }
    };

    let u2c = async {
        while let Some(Ok(msg)) = u_rx.next().await {
            let mapped = match msg {
                TungMsg::Binary(b) => AxumMsg::Binary(b),
                TungMsg::Text(t) => AxumMsg::Text(t.as_str().into()),
                TungMsg::Ping(p) => AxumMsg::Ping(p),
                TungMsg::Pong(p) => AxumMsg::Pong(p),
                TungMsg::Close(_) => {
                    let _ = c_tx.close().await;
                    break;
                }
                TungMsg::Frame(_) => continue,
            };
            if c_tx.send(mapped).await.is_err() {
                break;
            }
        }
    };

    tokio::select! {
        _ = c2u => {}
        _ = u2c => {}
    }
    Ok(())
}

/// `GET /api/sandbox/novnc/{*path}` — Proxies static noVNC HTML/JS/CSS viewer assets served by
/// `websockify --web /usr/share/novnc` inside the Tier 2 container.
pub async fn proxy_novnc_asset(
    State(state): State<AppState>,
    AxumPath(raw_path): AxumPath<String>,
) -> Response {
    let clean = raw_path.trim_start_matches('/');
    if clean.is_empty()
        || clean.contains("..")
        || clean.contains('\\')
        || clean.contains('\0')
        || clean.contains('\r')
        || clean.contains('\n')
    {
        return (StatusCode::BAD_REQUEST, "invalid asset path").into_response();
    }

    let tcp_override = std::env::var("ANU_NOVNC_TARGET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let fetched = if let Some(addr) = tcp_override {
        match TcpStream::connect(&addr).await {
            Ok(s) => fetch_http_over_stream(s, clean).await,
            Err(e) => Err(anyhow::anyhow!("connect failed: {e}")),
        }
    } else {
        fetch_http_over_unix(&state.tier2.novnc_socket_path(), clean).await
    };

    match fetched {
        Ok((status_code, content_type, body)) => {
            let status = StatusCode::from_u16(status_code).unwrap_or(StatusCode::BAD_GATEWAY);
            let mut resp = (status, body).into_response();
            let ct = HeaderValue::from_str(&content_type)
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
            resp.headers_mut().insert(header::CONTENT_TYPE, ct);
            resp
        }
        Err(e) => (
            StatusCode::SERVICE_UNAVAILABLE,
            format!("noVNC viewer unavailable: {e}"),
        )
            .into_response(),
    }
}

#[cfg(unix)]
async fn fetch_http_over_unix(
    sock_path: &Path,
    rel_path: &str,
) -> anyhow::Result<(u16, String, Vec<u8>)> {
    let stream = tokio::net::UnixStream::connect(sock_path).await?;
    fetch_http_over_stream(stream, rel_path).await
}

#[cfg(not(unix))]
async fn fetch_http_over_unix(
    _sock_path: &Path,
    _rel_path: &str,
) -> anyhow::Result<(u16, String, Vec<u8>)> {
    anyhow::bail!("Unix socket noVNC proxy requires Unix; set ANU_NOVNC_TARGET on this OS")
}

async fn fetch_http_over_stream<S>(
    mut stream: S,
    rel_path: &str,
) -> anyhow::Result<(u16, String, Vec<u8>)>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let req = format!(
        "GET /{rel_path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await?;
    stream.flush().await?;

    let mut raw = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = stream.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        if raw.len() + n > MAX_ASSET_BYTES {
            anyhow::bail!("noVNC asset exceeds 4 MiB cap");
        }
        raw.extend_from_slice(&buf[..n]);
    }

    let Some(split_pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        anyhow::bail!("malformed HTTP response from websockify");
    };
    let head = String::from_utf8_lossy(&raw[..split_pos]);
    let body = raw[split_pos + 4..].to_vec();

    let status_code = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse::<u16>().ok())
        .unwrap_or(502);

    let content_type = head
        .lines()
        .skip(1)
        .find_map(|line| {
            let (k, v) = line.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("content-type") {
                Some(v.trim().to_string())
            } else {
                None
            }
        })
        .unwrap_or_else(|| guess_mime(rel_path).to_string());

    Ok((status_code, content_type, body))
}

fn guess_mime(path: &str) -> &'static str {
    if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") || path.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".ico") {
        "image/x-icon"
    } else {
        "application/octet-stream"
    }
}

/// `GET /api/sandbox/snapshot` — Returns the latest JPEG screenshot captured by the browser driver.
pub async fn api_sandbox_snapshot(State(state): State<AppState>) -> Response {
    let st = state.tier2.live_view_status();
    let Some(b64) = st.last_screenshot_b64 else {
        return (StatusCode::NOT_FOUND, "No snapshot captured yet.").into_response();
    };
    match base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
        Ok(bytes) => {
            let mut resp = (StatusCode::OK, bytes).into_response();
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("image/jpeg"),
            );
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            );
            resp
        }
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Invalid snapshot encoding").into_response(),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use tokio::net::UnixListener;

    #[tokio::test]
    async fn novnc_asset_proxy_fetches_html_over_unix_socket() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("novnc.sock");
        let listener = UnixListener::bind(&sock).unwrap();

        let srv = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 512];
            let n = stream.read(&mut req_buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&req_buf[..n]);
            assert!(req_text.starts_with("GET /vnc.html HTTP/1.1"));
            let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html>noVNC</html>";
            stream.write_all(resp.as_bytes()).await.unwrap();
            stream.shutdown().await.unwrap();
        });

        let (status, ct, body) = fetch_http_over_unix(&sock, "vnc.html").await.unwrap();
        srv.await.unwrap();
        assert_eq!(status, 200);
        assert!(ct.contains("text/html"));
        assert_eq!(body, b"<html>noVNC</html>");
    }
}
