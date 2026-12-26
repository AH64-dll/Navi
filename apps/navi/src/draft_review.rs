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
                .custom_flags(libc::O_NOFOLLOW)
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn write_mailbox(dir: &Path, lines: &[Value]) {
        let mail = dir.join("mail");
        std::fs::create_dir_all(&mail).unwrap();
        let body = lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(mail.join("mailbox.jsonl"), body).unwrap();
    }

    #[test]
    fn draft_list_review_export_and_rejections() {
        let dir = std::env::temp_dir().join(format!("navi-draft-review-{}", crate::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let raw = "From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: Hi\r\n\r\nBody\r\n";
        write_mailbox(
            &dir,
            &[
                json!({"id":"1","draft":true,"raw":raw}),
                json!({"id":"2","draft":false,"raw":raw}),
            ],
        );

        let listed = review(&dir, &["list".into()]).unwrap();
        assert_eq!(listed["drafts"], json!(["1"]));
        assert!(review(&dir, &["review".into(), "2".into()]).is_err());

        let rev = review(&dir, &["review".into(), "1".into()]).unwrap();
        let sha = rev["sha256"].as_str().unwrap().to_string();
        assert_eq!(rev["message"], json!(raw));

        let bad_ext = dir.join("out.txt");
        assert!(
            review(
                &dir,
                &[
                    "export".into(),
                    "1".into(),
                    "--confirm".into(),
                    sha.clone(),
                    bad_ext.display().to_string(),
                ],
            )
            .is_err()
        );
        assert!(
            review(
                &dir,
                &[
                    "export".into(),
                    "1".into(),
                    "--confirm".into(),
                    "0".repeat(64),
                    dir.join("bad.eml").display().to_string(),
                ],
            )
            .is_err()
        );

        let dest = dir.join("approved.eml");
        let exported = review(
            &dir,
            &[
                "export".into(),
                "1".into(),
                "--confirm".into(),
                sha.clone(),
                dest.display().to_string(),
            ],
        )
        .unwrap();
        assert_eq!(exported["sent"], json!(false));
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), raw);
        assert_eq!(
            std::fs::metadata(&dest).unwrap().permissions().mode() & 0o777,
            0o600
        );
        // Second export to same path must fail.
        assert!(
            review(
                &dir,
                &[
                    "export".into(),
                    "1".into(),
                    "--confirm".into(),
                    sha.clone(),
                    dest.display().to_string(),
                ],
            )
            .is_err()
        );

        // Duplicate draft IDs must be rejected as ambiguous.
        write_mailbox(
            &dir,
            &[
                json!({"id":"1","draft":true,"raw":raw}),
                json!({"id":"1","draft":true,"raw":raw}),
            ],
        );
        assert!(review(&dir, &["review".into(), "1".into()]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
