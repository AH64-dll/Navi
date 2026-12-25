//! Security boundary primitives: secret redactor, symlink-proof path jail,
//! SSRF URL guard, QR SVG generator, and loopback HTTP security middleware
//! (imported & extended from Agent Connector).

use std::fs::File;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use axum::extract::{Request, State};
use axum::http::header::{AUTHORIZATION, CONTENT_SECURITY_POLICY, CONTENT_TYPE, HOST, ORIGIN};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use qrcode::QrCode;
use qrcode::render::svg;
use regex::Regex;
use subtle::ConstantTimeEq;
use thiserror::Error;
use url::Url;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SecurityError {
    #[error("path rejected: {0}")]
    InvalidPath(String),
    #[error("path escapes workspace sandbox")]
    PathEscape,
    #[error("access to sensitive/secret file is blocked: {0}")]
    SecretBlocked(String),
    #[error("url rejected: {0}")]
    UnsafeUrl(String),
    #[error("io error: {0}")]
    Io(String),
}

const RESERVED_WINDOWS_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

const BLOCKED_DIR_COMPONENTS: &[&str] = &[
    ".ssh", ".aws", ".kube", ".git", ".gnupg", ".claude", ".cursor", "appdata",
];

const BLOCKED_EXTENSIONS: &[&str] = &[
    "pem",
    "key",
    "pfx",
    "p12",
    "jks",
    "keystore",
    "kdbx",
    "ovpn",
    "sqlite",
    "sqlite3",
    "db",
    "keychain-db",
];

const BLOCKED_FILENAMES: &[&str] = &[
    ".env",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "_netrc",
    ".htpasswd",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    "credentials.json",
    "terraform.tfstate",
    "runtime.state",
    "daemon.state",
    "master.key",
];

const ALLOWED_DOT_DIRS: &[&str] = &[".agent-collab", ".github"];

/// Validates and parses relative path segments inside a sandboxed root.
fn parse_safe_segments(user_rel_path: &str) -> Result<Vec<String>, SecurityError> {
    if user_rel_path.is_empty() {
        return Err(SecurityError::InvalidPath("empty path".into()));
    }
    if user_rel_path.contains('\0') {
        return Err(SecurityError::InvalidPath("null byte in path".into()));
    }
    if user_rel_path.contains('\\') {
        return Err(SecurityError::InvalidPath(
            "backslashes are not permitted; use forward slashes".into(),
        ));
    }
    if user_rel_path.contains(':') {
        return Err(SecurityError::InvalidPath(
            "colons are not permitted".into(),
        ));
    }
    if user_rel_path.starts_with('/') {
        return Err(SecurityError::InvalidPath(
            "absolute paths are not permitted".into(),
        ));
    }

    let rel = Path::new(user_rel_path);
    let mut normal_segments: Vec<String> = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(os_str) => {
                let seg = os_str
                    .to_str()
                    .ok_or_else(|| SecurityError::InvalidPath("non-UTF-8 path".into()))?;
                validate_segment(seg)?;
                normal_segments.push(seg.to_string());
            }
            _ => {
                return Err(SecurityError::InvalidPath(
                    "only normal relative path components are allowed".into(),
                ));
            }
        }
    }

    if normal_segments.is_empty() {
        return Err(SecurityError::InvalidPath("empty relative path".into()));
    }

    check_secret_rules(&normal_segments)?;
    Ok(normal_segments)
}

/// Resolves an existing relative path safely inside `root`, blocking traversal, symlinks escaping root,
/// Windows device names/ADS, and sensitive credential files.
pub fn resolve_safe_path(root: &Path, user_rel_path: &str) -> Result<PathBuf, SecurityError> {
    let normal_segments = parse_safe_segments(user_rel_path)?;

    let canon_root = dunce::canonicalize(root)
        .map_err(|e| SecurityError::Io(format!("cannot canonicalize root: {e}")))?;

    let mut cur = canon_root.clone();
    for seg in &normal_segments {
        cur.push(seg);
    }

    let canon_target = dunce::canonicalize(&cur)
        .map_err(|e| SecurityError::Io(format!("cannot resolve target path: {e}")))?;

    let relative_canon = strip_root_components(&canon_root, &canon_target)?;
    check_secret_rules(&relative_canon)?;
    Ok(canon_target)
}

/// Resolves a relative path for creating or overwriting a file inside `root` without allowing
/// traversal, symlinks (either on ancestors or the leaf), or writes to sensitive filenames.
pub fn resolve_safe_write_path(root: &Path, user_rel_path: &str) -> Result<PathBuf, SecurityError> {
    let normal_segments = parse_safe_segments(user_rel_path)?;
    let canon_root = dunce::canonicalize(root)
        .map_err(|e| SecurityError::Io(format!("cannot canonicalize root: {e}")))?;

    let mut cur = canon_root.clone();
    for seg in &normal_segments {
        cur.push(seg);
        if let Ok(meta) = std::fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return Err(SecurityError::PathEscape);
            }
            let canon_cur = dunce::canonicalize(&cur)
                .map_err(|e| SecurityError::Io(format!("cannot canonicalize ancestor: {e}")))?;
            let rel_canon = strip_root_components(&canon_root, &canon_cur)?;
            check_secret_rules(&rel_canon)?;
        }
    }
    Ok(cur)
}

/// Reads a validated workspace file with a strict streaming byte cap and redacts secrets.
pub fn read_safe_file_bounded(
    root: &Path,
    user_rel_path: &str,
    max_bytes: usize,
) -> Result<(String, bool), SecurityError> {
    let safe_path = resolve_safe_path(root, user_rel_path)?;
    let meta = std::fs::symlink_metadata(&safe_path)
        .map_err(|e| SecurityError::Io(format!("stat failed: {e}")))?;
    if !meta.is_file() {
        return Err(SecurityError::InvalidPath(
            "target is not a regular file".into(),
        ));
    }

    let file = File::open(&safe_path).map_err(|e| SecurityError::Io(e.to_string()))?;
    let cap = max_bytes.min(protocol::MAX_TOOL_OUTPUT_BYTES);
    let mut buf = Vec::with_capacity(cap.min(64 * 1024));
    file.take((cap as u64).saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| SecurityError::Io(e.to_string()))?;

    let truncated = buf.len() > cap;
    if truncated {
        buf.truncate(cap);
    }
    let text = String::from_utf8_lossy(&buf);
    Ok((redact_secrets(&text), truncated))
}

/// Validates an outbound HTTP(S) URL, blocking loopback, private RFC1918, link-local,
/// and cloud metadata (`169.254.169.254`) targets to defeat SSRF.
pub fn validate_public_https_url(raw: &str) -> Result<Url, SecurityError> {
    let parsed = Url::parse(raw.trim()).map_err(|e| SecurityError::UnsafeUrl(e.to_string()))?;
    if parsed.scheme() != "https" {
        return Err(SecurityError::UnsafeUrl(
            "only https:// URLs are permitted".into(),
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(SecurityError::UnsafeUrl(
            "embedded credentials in URLs are blocked".into(),
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| SecurityError::UnsafeUrl("missing host".into()))?;
    let lower = host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower == "metadata.google.internal"
    {
        return Err(SecurityError::UnsafeUrl(format!(
            "private host '{host}' is blocked"
        )));
    }
    // Strip IPv6 brackets (Url::host_str returns "[::1]") before parsing IpAddr.
    let bare_host = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = bare_host.parse::<IpAddr>()
        && is_private_or_reserved_ip(ip)
    {
        return Err(SecurityError::UnsafeUrl(format!(
            "non-public IP '{ip}' is blocked"
        )));
    }
    Ok(parsed)
}

pub fn is_private_or_reserved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_private_or_reserved_ip(IpAddr::V4(v4));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Returns true if the input appears to contain credentials, private keys, or API tokens.
pub fn contains_secret(input: &str) -> bool {
    redact_secrets(input) != input
}

/// Redacts common secrets (private keys, API keys, Telegram bot tokens, Google keys,
/// GitHub/AWS tokens, JWTs, bearer headers, inline passwords) before logs or wire egress.
pub fn redact_secrets(input: &str) -> String {
    static PATTERNS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
        let specs: &[(&str, &str)] = &[
            (r"\bac1_[A-Za-z0-9_-]{20,}", "[REDACTED_INVITE]"),
            (
                r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
                "[REDACTED_PRIVATE_KEY]",
            ),
            (
                r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b",
                "[REDACTED_GITHUB_TOKEN]",
            ),
            (r"\bgithub_pat_[A-Za-z0-9_]{20,}\b", "[REDACTED_GITHUB_PAT]"),
            (r"\bsk-or-v1-[A-Za-z0-9]{20,}\b", "[REDACTED_OPENROUTER_KEY]"),
            (r"\bsk-ant-[A-Za-z0-9_-]{20,}\b", "[REDACTED_ANTHROPIC_KEY]"),
            (
                r"\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b",
                "[REDACTED_API_KEY]",
            ),
            (r"\bsk-[A-Za-z0-9_-]{20,}\b", "[REDACTED_API_KEY]"),
            (r"\bAIza[0-9A-Za-z_-]{30,}\b", "[REDACTED_GOOGLE_KEY]"),
            (
                r"\b\d{8,12}:[A-Za-z0-9_-]{30,}\b",
                "[REDACTED_TELEGRAM_TOKEN]",
            ),
            (r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "[REDACTED_AWS_KEY]"),
            (
                r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b",
                "[REDACTED_JWT]",
            ),
            (
                r"(?i)(Bearer\s+)([A-Za-z0-9._~+/=-]{20,})",
                "$1[REDACTED_TOKEN]",
            ),
            (
                r"(?i)(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*([:=])\s*['\x22]?([^\s'\x22]{8,})['\x22]?",
                "$1$2[REDACTED]",
            ),
        ];
        specs
            .iter()
            .filter_map(|(pat, rep)| Regex::new(pat).ok().map(|re| (re, *rep)))
            .collect()
    });

    let mut out = input.to_string();
    for (re, replacement) in PATTERNS.iter() {
        out = re.replace_all(&out, *replacement).into_owned();
    }
    out
}

/// Renders a crisp, high-contrast SVG QR code for browser display (never terminal ASCII!).
pub fn render_qr_svg(payload: &str) -> anyhow::Result<String> {
    let code = QrCode::new(payload.as_bytes())?;
    Ok(code
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .dark_color(svg::Color("#111111"))
        .light_color(svg::Color("#ffffff"))
        .build())
}

/// Loopback security config for the local Anu Bot HTTP server.
#[derive(Clone)]
pub struct LocalSecurityConfig {
    pub port: u16,
    pub mcp_token: String,
    pub csrf_token: String,
}

/// Defeats DNS rebinding, cross-origin browser attacks, and CSRF on the local server.
pub async fn loopback_security_middleware(
    State(cfg): State<LocalSecurityConfig>,
    req: Request,
    next: Next,
) -> Response {
    let host = req
        .headers()
        .get(HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !is_allowed_loopback_host(host, cfg.port) {
        return (StatusCode::FORBIDDEN, "forbidden host").into_response();
    }

    if let Some(origin) = req.headers().get(ORIGIN).and_then(|v| v.to_str().ok())
        && !is_allowed_loopback_origin(origin, cfg.port)
    {
        return (StatusCode::FORBIDDEN, "forbidden origin").into_response();
    }

    if let Some(sfs) = req
        .headers()
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        && sfs.eq_ignore_ascii_case("cross-site")
    {
        return (StatusCode::FORBIDDEN, "cross-site request blocked").into_response();
    }

    let path = req.uri().path().to_string();
    let method = req.method().clone();

    if path.starts_with("/mcp") {
        let auth = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .unwrap_or("");
        if !ct_eq(auth, &cfg.mcp_token) {
            return (StatusCode::UNAUTHORIZED, "missing or invalid bearer token").into_response();
        }
    }

    if path.starts_with("/api/")
        && matches!(
            method,
            Method::POST | Method::PUT | Method::DELETE | Method::PATCH
        )
    {
        let csrf = req
            .headers()
            .get("x-csrf-token")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !ct_eq(csrf, &cfg.csrf_token) {
            return (StatusCode::FORBIDDEN, "missing or invalid CSRF token").into_response();
        }
        let ct = req
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !ct.to_ascii_lowercase().starts_with("application/json") {
            return (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "expected application/json",
            )
                .into_response();
        }
    }

    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; img-src 'self' data:; frame-src 'self'; frame-ancestors 'self'",
        ),
    );
    headers.insert("x-frame-options", HeaderValue::from_static("SAMEORIGIN"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    resp
}

pub fn is_allowed_loopback_host(host: &str, port: u16) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return false;
    }
    let allowed = [
        format!("localhost:{port}"),
        format!("127.0.0.1:{port}"),
        format!("[::1]:{port}"),
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "[::1]".to_string(),
    ];
    allowed.iter().any(|a| a.eq_ignore_ascii_case(trimmed))
}

pub fn is_allowed_loopback_origin(origin: &str, port: u16) -> bool {
    let trimmed = origin.trim();
    let allowed = [
        format!("http://localhost:{port}"),
        format!("http://127.0.0.1:{port}"),
        format!("http://[::1]:{port}"),
    ];
    allowed.iter().any(|a| a.eq_ignore_ascii_case(trimmed))
}

pub fn ct_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

fn validate_segment(seg: &str) -> Result<(), SecurityError> {
    let trimmed_win = seg.trim_end_matches(['.', ' ']);
    if trimmed_win.is_empty() {
        return Err(SecurityError::InvalidPath("empty segment".into()));
    }
    let stem = trimmed_win
        .split('.')
        .next()
        .unwrap_or(trimmed_win)
        .to_ascii_lowercase();
    if RESERVED_WINDOWS_NAMES.contains(&stem.as_str()) {
        return Err(SecurityError::InvalidPath(format!(
            "reserved device name '{seg}'"
        )));
    }
    Ok(())
}

fn check_secret_rules(segments: &[String]) -> Result<(), SecurityError> {
    let last_idx = segments.len().saturating_sub(1);
    for (idx, seg) in segments.iter().enumerate() {
        let cleaned = seg.trim_end_matches(['.', ' ']).to_ascii_lowercase();
        if BLOCKED_DIR_COMPONENTS.contains(&cleaned.as_str()) {
            return Err(SecurityError::SecretBlocked(seg.clone()));
        }
        if cleaned.starts_with('.') {
            if idx < last_idx {
                if !ALLOWED_DOT_DIRS.contains(&cleaned.as_str()) {
                    return Err(SecurityError::SecretBlocked(seg.clone()));
                }
            } else {
                let safe_leaf = [".gitignore", ".gitattributes", ".editorconfig"];
                if !safe_leaf.contains(&cleaned.as_str()) {
                    return Err(SecurityError::SecretBlocked(seg.clone()));
                }
            }
        }
        if idx == last_idx {
            if BLOCKED_FILENAMES.contains(&cleaned.as_str())
                || cleaned.starts_with(".env")
                || cleaned.starts_with("service-account")
                || cleaned.starts_with("id_rsa")
                || cleaned.starts_with("id_ed25519")
            {
                return Err(SecurityError::SecretBlocked(seg.clone()));
            }
            if let Some((_, ext)) = cleaned.rsplit_once('.')
                && BLOCKED_EXTENSIONS.contains(&ext)
            {
                return Err(SecurityError::SecretBlocked(seg.clone()));
            }
        }
    }
    Ok(())
}

fn strip_root_components(root: &Path, candidate: &Path) -> Result<Vec<String>, SecurityError> {
    let root_comps: Vec<String> = root
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    let cand_comps: Vec<String> = candidate
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if cand_comps.len() < root_comps.len() {
        return Err(SecurityError::PathEscape);
    }
    for (r, c) in root_comps.iter().zip(cand_comps.iter()) {
        let eq = if cfg!(windows) {
            r.eq_ignore_ascii_case(c)
        } else {
            r == c
        };
        if !eq {
            return Err(SecurityError::PathEscape);
        }
    }
    Ok(cand_comps[root_comps.len()..].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redactor_strips_telegram_openrouter_and_google_keys() {
        let raw = "tg=123456789:AAH_abcdefghijklmnopqrstuvwxyz12345 \
                   or=sk-or-v1-1234567890abcdef1234567890abcdef \
                   gg=AIzaSyA1234567890123456789012345678901";
        let red = redact_secrets(raw);
        assert!(!red.contains("123456789:AAH"));
        assert!(!red.contains("sk-or-v1-"));
        assert!(!red.contains("AIzaSyA"));
        assert!(red.contains("[REDACTED_TELEGRAM_TOKEN]"));
        assert!(red.contains("[REDACTED_OPENROUTER_KEY]"));
        assert!(red.contains("[REDACTED_GOOGLE_KEY]"));
    }

    #[test]
    fn url_guard_blocks_ssrf_and_allows_public_https() {
        assert!(validate_public_https_url("http://example.com").is_err());
        assert!(validate_public_https_url("https://127.0.0.1/secret").is_err());
        assert!(validate_public_https_url("https://[::1]/secret").is_err());
        assert!(validate_public_https_url("https://[::ffff:127.0.0.1]/secret").is_err());
        assert!(validate_public_https_url("https://[::ffff:169.254.169.254]/latest").is_err());
        assert!(validate_public_https_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_public_https_url("https://localhost:8080").is_err());
        assert!(validate_public_https_url("https://api.monid.ai/v1/discover").is_ok());
    }

    #[test]
    fn qr_svg_renders_valid_svg() {
        let svg = render_qr_svg("https://t.me/test_bot?start=claim_123").unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
    }
}
