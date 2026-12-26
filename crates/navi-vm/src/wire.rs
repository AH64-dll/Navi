use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};

pub const MAX_FRAME: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Job {
    pub id: String,
    pub generation: String,
    pub kind: String,
    pub goal: String,
    pub deadline: u64,
}

impl Job {
    pub fn validate(&self, generation: &str, now: u64) -> Result<()> {
        ensure!(
            !self.id.is_empty() && self.id.len() <= 64,
            "invalid id length"
        );
        ensure!(
            self.id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "invalid id byte"
        );
        ensure!(
            self.generation.len() == 32 && self.generation.bytes().all(|b| b.is_ascii_hexdigit()),
            "generation must be 32 hex digits"
        );
        ensure!(self.generation == generation, "generation mismatch");
        ensure!(
            matches!(self.kind.as_str(), "fixture" | "text" | "python"),
            "invalid kind"
        );
        ensure!(
            !self.goal.trim().is_empty()
                && self.goal.len() <= if self.kind == "python" { 65536 } else { 4096 },
            "invalid goal length"
        );
        ensure!(self.deadline > now, "deadline must be in the future");
        ensure!(self.deadline - now <= 300, "deadline too far");
        Ok(())
    }
}

pub fn send(w: &mut impl Write, value: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(value).context("serialize")?;
    ensure!(bytes.len() <= MAX_FRAME, "frame too large");
    w.write_all(&(bytes.len() as u32).to_be_bytes())?;
    w.write_all(&bytes)?;
    w.flush()?;
    Ok(())
}

pub fn recv<T: serde::de::DeserializeOwned>(r: &mut impl Read) -> Result<T> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).context("read length")?;
    let len = u32::from_be_bytes(len) as usize;
    ensure!(len <= MAX_FRAME, "frame too large");
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf).context("read body")?;
    serde_json::from_slice(&buf).context("deserialize")
}

#[cfg(test)]
mod tests {
    use super::*;

    const GEN: &str = "0123456789abcdef0123456789abcdef";

    fn job() -> Job {
        Job {
            id: "job_1-a".into(),
            generation: GEN.into(),
            kind: "text".into(),
            goal: "do the thing".into(),
            deadline: 1000,
        }
    }

    #[test]
    fn validates() {
        assert!(job().validate(GEN, 900).is_ok());
    }

    #[test]
    fn rejects_bad_fields() {
        let mut j = job();
        j.id = "bad id".into();
        assert!(j.validate(GEN, 900).is_err());
        let mut j = job();
        j.id = String::new();
        assert!(j.validate(GEN, 900).is_err());
        let mut j = job();
        j.generation = "a".repeat(31);
        assert!(j.validate(GEN, 900).is_err());
        assert!(job().validate(&"f".repeat(32), 900).is_err());
        let mut j = job();
        j.kind = "other".into();
        assert!(j.validate(GEN, 900).is_err());
        let mut j = job();
        j.goal = String::new();
        assert!(j.validate(GEN, 900).is_err());
        let mut j = job();
        j.deadline = 900;
        assert!(j.validate(GEN, 900).is_err());
        let mut j = job();
        j.deadline = 1201;
        assert!(j.validate(GEN, 900).is_err());
    }

    #[test]
    fn roundtrip() {
        let mut buf = Vec::new();
        send(&mut buf, &job()).unwrap();
        let out: Job = recv(&mut buf.as_slice()).unwrap();
        assert_eq!(out.id, "job_1-a");
        assert_eq!(out.deadline, 1000);
    }

    #[test]
    fn rejects_oversized_and_unknown() {
        let buf = ((MAX_FRAME as u32) + 1).to_be_bytes().to_vec();
        assert!(recv::<Job>(&mut buf.as_slice()).is_err());
        let json =
            br#"{"id":"a","generation":"x","kind":"text","goal":"g","deadline":1,"extra":true}"#;
        assert!(serde_json::from_slice::<Job>(json).is_err());
    }
}
