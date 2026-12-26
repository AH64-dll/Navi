//! Local human review and explicit export. This command has no transport.
use navi_connectors::mail_client::MailStore;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs::OpenOptions, io::Write, os::unix::fs::OpenOptionsExt, path::Path};

pub fn run(args: &[String]) -> crate::Result<()> {
    if std::env::var_os("NAVI_WORKSPACE_PROFILE").is_some()
        || std::env::var("NAVI_ISOLATED").as_deref() == Ok("1")
        || std::env::var("NAVI_WINDOW_MODE").as_deref() == Ok("sandbox")
    {
        return Err("Draft review requires a personal profile".into());
    }
    println!("{}", review(&crate::paths().0, args)?);
    Ok(())
}

fn review(data: &Path, args: &[String]) -> crate::Result<Value> {
    let store = MailStore::open(data).map_err(|e| e.to_string())?;
    let drafts = store.messages().iter().filter(|m| m.draft);
    if matches!(args, [op] if op == "list") {
        return Ok(json!({"drafts":drafts.map(|m| &m.id).collect::<Vec<_>>()}));
    }
    let usage = "Use drafts list, drafts review ID or drafts export ID --confirm DIGEST FILE.eml";
    let id = args.get(1).ok_or(usage)?;
    let mut matches = drafts.filter(|m| m.id == *id);
    let draft = matches.next().ok_or("Unknown draft")?;
    if matches.next().is_some() {
        return Err("Ambiguous draft ID".into());
    }
    let digest: String = Sha256::digest(draft.raw.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    match args {
        [op, _] if op == "review" => Ok(json!({"id":id,"message":draft.raw,"sha256":digest})),
        [op, _, flag, hash, dest] if op == "export" && flag == "--confirm" => {
            if *hash != digest {
                return Err("Draft changed or digest incorrect. Review again.".into());
            }
            if !dest.ends_with(".eml") {
                return Err("Choose a new .eml file".into());
            }
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(dest)
                .map_err(|e| e.to_string())?;
            file.write_all(draft.raw.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            Ok(json!({"id":id,"exported":dest,"sent":false}))
        }
        _ => Err(usage.into()),
    }
}
