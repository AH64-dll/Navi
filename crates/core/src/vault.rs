//! Encrypted Saved Passwords & Secrets Vault (AES-256-GCM + domain-pinned blind-fill).
//! Secrets are encrypted at rest using a 0600 local master keyfile and NEVER enter LLM chat text.

use std::path::Path;

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, Key, KeyInit, Nonce};
use anyhow::{Context, Result};
use base64::Engine;
use rand::Rng;
use url::Url;

pub struct VaultCipher {
    cipher: Aes256Gcm,
}

impl VaultCipher {
    /// Loads or creates a 256-bit random master key at `<data_dir>/master.key` with 0600 perms.
    pub fn open_or_create(data_dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(data_dir)?;
        let key_path = data_dir.join("master.key");
        let raw_key = if key_path.exists() {
            let encoded = std::fs::read_to_string(&key_path)
                .with_context(|| format!("failed to read {}", key_path.display()))?;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .context("corrupt master.key")?;
            if decoded.len() != 32 {
                anyhow::bail!("master.key must be 32 bytes");
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&decoded);
            arr
        } else {
            let mut arr = [0u8; 32];
            rand::rng().fill_bytes(&mut arr);
            let encoded = base64::engine::general_purpose::STANDARD.encode(arr);
            let tmp = data_dir.join(format!("master.key.{}.tmp", std::process::id()));
            crate::lock::write_file_private(&tmp, encoded.as_bytes())?;
            std::fs::rename(&tmp, &key_path)?;
            arr
        };

        let key = Key::<Aes256Gcm>::from(raw_key);
        Ok(Self {
            cipher: Aes256Gcm::new(&key),
        })
    }

    pub fn encrypt(&self, plaintext: &str) -> Result<(Vec<u8>, Vec<u8>)> {
        let mut nonce_bytes = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from(nonce_bytes);
        let ciphertext = self
            .cipher
            .encrypt(&nonce, plaintext.as_bytes())
            .map_err(|e| anyhow::anyhow!("vault encryption failed: {e}"))?;
        Ok((ciphertext, nonce_bytes.to_vec()))
    }

    pub fn decrypt(&self, ciphertext: &[u8], nonce_bytes: &[u8]) -> Result<String> {
        let arr: [u8; 12] = nonce_bytes
            .try_into()
            .map_err(|_| anyhow::anyhow!("invalid vault nonce length"))?;
        let nonce = Nonce::from(arr);
        let plain = self
            .cipher
            .decrypt(&nonce, ciphertext)
            .map_err(|e| anyhow::anyhow!("vault decryption failed: {e}"))?;
        String::from_utf8(plain).context("decrypted vault secret is not UTF-8")
    }
}

/// Enforces strict domain pinning before releasing a secret to the Tier 2 blind-fill hook.
pub fn domain_matches_url(pinned_domain: &str, page_url: &str) -> bool {
    let raw_pin = pinned_domain.trim();
    if raw_pin.is_empty() || raw_pin.contains('*') || raw_pin.contains(' ') {
        return false;
    }
    let pin_candidate = if raw_pin.contains("://") {
        raw_pin.to_string()
    } else {
        format!("https://{raw_pin}")
    };
    let Ok(pin_url) = Url::parse(&pin_candidate) else {
        return false;
    };
    let Some(pinned_host) = pin_url.host_str() else {
        return false;
    };
    let pinned = pinned_host.trim_end_matches('.').to_ascii_lowercase();
    // Reject bare TLDs/single-label hosts (e.g. "com") so a bad pin cannot match unrelated sites.
    if pinned.is_empty() || !pinned.contains('.') || pinned.starts_with('.') {
        return false;
    }
    let Ok(parsed) = Url::parse(page_url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed
        .host_str()
        .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
    else {
        return false;
    };
    host == pinned || host.ends_with(&format!(".{pinned}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_roundtrips_and_enforces_domain_pinning() {
        let dir = tempfile::tempdir().unwrap();
        let v = VaultCipher::open_or_create(dir.path()).unwrap();
        let (ct, nonce) = v.encrypt("super-secret-password").unwrap();
        assert_ne!(ct, b"super-secret-password");
        assert_eq!(v.decrypt(&ct, &nonce).unwrap(), "super-secret-password");

        assert!(domain_matches_url("github.com", "https://github.com/login"));
        assert!(domain_matches_url(
            "github.com",
            "https://gist.github.com/login"
        ));
        assert!(!domain_matches_url(
            "github.com",
            "https://evil-github.com/login"
        ));
        assert!(!domain_matches_url("github.com", "http://github.com/login"));
        assert!(!domain_matches_url("com", "https://github.com/login"));
        assert!(!domain_matches_url("*.github.com", "https://gist.github.com/login"));
        assert!(domain_matches_url("https://github.com/login", "https://github.com/settings"));
    }
}
