use anyhow::Result;
use serde_json::{Value, json};
use std::{
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use uuid::Uuid;

struct Cleanup(PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn issue(root: &Path) -> Result<()> {
    std::fs::create_dir_all(root.parent().unwrap())?;
    let status = Command::new("python3")
        .args([
            "-c",
            "from certificates import issue; import sys; issue(sys.argv[1])",
        ])
        .arg(root)
        .current_dir("python")
        .status()?;
    anyhow::ensure!(status.success(), "issue failed");
    Ok(())
}

fn connect(host: &Path, guest: &Path, message: Value, timeout: Duration) -> Result<Value> {
    let (c, s) = UnixStream::pair()?;
    for stream in [&c, &s] {
        stream.set_read_timeout(Some(timeout))?;
        stream.set_write_timeout(Some(timeout))?;
    }
    let guest = guest.to_path_buf();
    let server = std::thread::spawn(move || -> Result<()> {
        let mut stream = navi_vm::tls::server(s, &guest)?;
        let value = navi_vm::wire::recv::<Value>(&mut stream)?;
        navi_vm::wire::send(&mut stream, &value)
    });
    let client = (|| -> Result<Value> {
        let mut stream = navi_vm::tls::client(c, &host)?;
        navi_vm::wire::send(&mut stream, &message)?;
        navi_vm::wire::recv::<Value>(&mut stream)
    })();
    let server = server
        .join()
        .map_err(|_| anyhow::anyhow!("server panicked"))?;
    client.and_then(|value| server.map(|_| value))
}

#[test]
fn mutual_tls_trust_and_echo() -> Result<()> {
    let base = std::env::temp_dir().join(format!("navi-tls-{}", Uuid::new_v4()));
    let _cleanup = Cleanup(base.clone());
    let (trusted, untrusted) = (base.join("trusted"), base.join("untrusted"));
    issue(&trusted)?;
    issue(&untrusted)?;
    let timeout = Duration::from_secs(5);
    let message = json!({"msg": "hello", "n": 1});
    let echoed = connect(
        &trusted.join("host"),
        &trusted.join("guest"),
        message.clone(),
        timeout,
    )?;
    assert_eq!(echoed, message);
    let rejected = connect(
        &trusted.join("host"),
        &untrusted.join("guest"),
        json!({"msg": "bad"}),
        timeout,
    );
    assert!(rejected.is_err());
    Ok(())
}
