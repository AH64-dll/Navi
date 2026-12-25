//! Optional pluggable iMessage adapters (off by default):
//! - Linq ($0 Hobby managed iMessage/RCS/SMS via REST + HMAC-SHA256 webhooks)
//! - BlueBubbles (self-hosted macOS iMessage bridge).

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Constant-time HMAC-SHA256 signature verification for inbound Linq webhooks.
pub fn verify_linq_webhook_hmac(secret: &str, body: &[u8], provided_hex: &str) -> bool {
    let computed = hmac_sha256_hex(secret.as_bytes(), body);
    let clean = provided_hex
        .trim()
        .strip_prefix("sha256=")
        .unwrap_or(provided_hex.trim())
        .to_ascii_lowercase();
    if computed.len() != clean.len() {
        return false;
    }
    computed.as_bytes().ct_eq(clean.as_bytes()).into()
}

fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    let mut key_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut o_pad = [0x5cu8; 64];
    let mut i_pad = [0x36u8; 64];
    for i in 0..64 {
        o_pad[i] ^= key_block[i];
        i_pad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(i_pad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_pad);
    outer.update(inner_hash);
    hex::encode(outer.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linq_hmac_verifies_valid_and_rejects_tampered() {
        let sig = hmac_sha256_hex(b"topsecret", br#"{"event":"message"}"#);
        assert!(verify_linq_webhook_hmac("topsecret", br#"{"event":"message"}"#, &sig));
        assert!(!verify_linq_webhook_hmac("topsecret", br#"{"event":"tampered"}"#, &sig));
    }
}
