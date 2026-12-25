//! Verify the effective Linux boundary before advertising a named sandbox.
use serde_json::{Value, json};
use std::{
    env, fs,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

pub(super) fn describe(name: Option<&str>, isolated: bool) -> Value {
    json!({"mode":if name.is_some() {"sandbox"} else if isolated {"isolated_test"} else {"personal"},
        "name":name,"os_sandbox":name.is_some()})
}

pub(super) fn active(isolated: bool) -> Result<Option<String>, String> {
    let Some(name) = env::var_os("NAVI_WORKSPACE_PROFILE") else {
        return Ok(None);
    };
    let name = name.to_str().ok_or("Invalid workspace name")?;
    if !isolated
        || env::var("HOME").as_deref() != Ok("/home/navi")
        || env::var("NAVI_DATA_DIR").as_deref() != Ok("/state/data")
        || env::var("NAVI_RUNTIME_DIR").as_deref() != Ok("/state/run")
    {
        return Err("Private workspace requires isolated launcher paths".into());
    }
    // The launcher mounts this small, regular record read-only. An
    // unexpected file type or oversized record must never block daemon boot.
    let proof = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open("/run/navi-boundary.json")
        .map_err(|_| "Sandbox boundary record missing")?;
    let metadata = proof.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > 4096 {
        return Err("Invalid sandbox boundary record".into());
    }
    let mut bytes = Vec::new();
    proof
        .take(4097)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 4096 {
        return Err("Invalid sandbox boundary record".into());
    }
    let proof: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    check(name, &proof, |n| {
        fs::read_link(Path::new("/proc/self/ns").join(n))
            .ok()?
            .into_os_string()
            .into_string()
            .ok()
    })?;
    Ok(Some(name.into()))
}

fn check(
    name: &str,
    proof: &Value,
    current: impl Fn(&str) -> Option<String>,
) -> Result<(), String> {
    if name.len() > 32
        || !name
            .as_bytes()
            .first()
            .is_some_and(|c| c.is_ascii_lowercase())
        || !name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        || matches!(name, "personal" | "host" | "this-pc")
        || proof["name"].as_str() != Some(name)
    {
        return Err("Invalid workspace identity".into());
    }
    for ns in ["user", "mnt", "pid", "ipc", "net", "uts"] {
        let outer = proof["outer"][ns]
            .as_str()
            .ok_or("Missing outer namespace")?;
        let inner = current(ns).ok_or("Cannot verify sandbox namespace")?;
        let prefix = format!("{ns}:[");
        let valid = |s: &str| {
            s.strip_prefix(&prefix)
                .and_then(|v| v.strip_suffix(']'))
                .is_some_and(|v| !v.is_empty() && v.bytes().all(|n| n.is_ascii_digit()))
        };
        if !valid(outer) || !valid(&inner) || outer == inner {
            return Err(format!("Sandbox {ns} namespace not isolated"));
        }
    }
    Ok(())
}

pub(super) fn allowed(op: &str) -> bool {
    matches!(
        op,
        "ping" | "status" | "window_state" | "messages" | "message_save" | "workspace_stop"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_all_boundaries_and_profile_name() {
        let mut proof = json!({"name":"demo","outer":{}});
        let keys = ["user", "mnt", "pid", "ipc", "net", "uts"];
        for k in keys {
            proof["outer"][k] = json!(format!("{k}:[1]"));
        }
        let inner = |n: &str| Some(format!("{n}:[2]"));
        assert!(check("demo", &proof, inner).is_ok());
        assert!(check("wrong", &proof, inner).is_err());
        for k in keys {
            assert!(
                check("demo", &proof, |n| if n == k {
                    Some(format!("{n}:[1]"))
                } else {
                    inner(n)
                })
                .is_err()
            );
        }
        assert!(check("demo", &proof, |_| None).is_err());
        proof["outer"]["net"] = json!("");
        assert!(check("demo", &proof, inner).is_err());
    }
    #[test]
    fn denies_host_and_unknown_operations() {
        for op in [
            "desk",
            "create",
            "command",
            "session_resume",
            "browser_agent_start",
            "settings",
            "unknown",
        ] {
            assert!(!allowed(op));
        }
        assert!(allowed("ping") && allowed("window_state"));
        assert_eq!(describe(None, true)["os_sandbox"], false);
    }
}
