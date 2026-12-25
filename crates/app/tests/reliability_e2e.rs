//! End-to-end HTTP, Security, Reliability & UX integration tests against the real `anu-bot` Axum server.

use std::path::PathBuf;
use std::sync::Arc;

use anu_bot::routes::build_router;
use anu_bot::state::AppState;
use anu_brains::{BrainRouter, EchoTestDriver};
use anu_core::security::LocalSecurityConfig;
use serde_json::{Value, json};
use tokio::net::TcpListener;

async fn spawn_test_server() -> (String, String, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let csrf = "test-csrf-token-123456".to_string();
    let sec = LocalSecurityConfig {
        port,
        mcp_token: "test-mcp-token-123456".into(),
        csrf_token: csrf.clone(),
    };
    let skills_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skills");
    let state = AppState::initialize(dir.path().to_path_buf(), skills_dir, port, sec).unwrap();
    // Attach deterministic echo brain so AG-UI SSE chat can run offline in CI
    state.runtime.set_router(Some(BrainRouter::new(
        Arc::new(EchoTestDriver {
            label: "test-brain".into(),
            fail_with: None,
        }),
        None,
    )));
    // Seed an interrupted run to verify honest crash recovery UI payload
    let _ = state
        .store
        .start_run("main", "web", "Send weekly update")
        .unwrap();
    let _ = state.store.recover_interrupted_runs().unwrap();

    let app = build_router(state);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://127.0.0.1:{port}"), csrf, dir)
}

#[tokio::test]
async fn embedded_ui_and_loopback_security_guards_work() {
    let (base, csrf, _dir) = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Embedded React UI is served at `/`
    let index = client.get(&base).send().await.unwrap();
    assert_eq!(index.status(), 200);
    let html = index.text().await.unwrap();
    assert!(
        html.contains("<div id=\"root\">"),
        "embedded React index.html must load"
    );

    // 2. DNS rebinding guard rejects forged Host header
    let evil = client
        .get(format!("{base}/api/bootstrap"))
        .header("Host", "evil.example.com")
        .send()
        .await
        .unwrap();
    assert_eq!(evil.status(), 403);

    // 3. CSRF guard rejects mutating POST without X-CSRF-Token
    let no_csrf = client
        .post(format!("{base}/api/setup/complete"))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(no_csrf.status(), 403);

    // 4. Valid bootstrap + CSRF succeeds
    let boot: Value = client
        .get(format!("{base}/api/bootstrap"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(boot["csrf_token"], csrf);
    assert_eq!(boot["setup_complete"], false);

    let ok = client
        .post(format!("{base}/api/setup/complete"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status(), 200);
}

#[tokio::test]
async fn ag_ui_sse_chat_memory_vault_peers_and_doctor_e2e() {
    let (base, csrf, _dir) = spawn_test_server().await;
    let client = reqwest::Client::new();

    // 1. Interrupted run surfaces cleanly in history and can be cancelled
    let hist: Value = client
        .get(format!("{base}/api/chat/history?conversation_id=main"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(hist["interrupted_runs"].as_array().unwrap().len(), 1);
    let run_id = hist["interrupted_runs"][0]["run_id"].as_str().unwrap();
    let rec = client
        .post(format!("{base}/api/chat/recover"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "conversation_id": "main", "run_id": run_id, "action": "cancel" }))
        .send()
        .await
        .unwrap();
    assert_eq!(rec.status(), 200);

    // 2. AG-UI SSE streams RUN_STARTED -> TEXT_MESSAGE_CONTENT -> RUN_FINISHED
    let sse_resp = client
        .post(format!("{base}/api/ag-ui/run"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "conversation_id": "main", "message": "Remember that I prefer morning flights." }))
        .send()
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), 200);
    let sse_body = sse_resp.text().await.unwrap();
    assert!(sse_body.contains("RUN_STARTED"));
    assert!(sse_body.contains("TEXT_MESSAGE_CONTENT"));
    assert!(sse_body.contains("RUN_FINISHED"));

    // 3. Memory learned automatically & secret memories rejected
    let mems: Value = client
        .get(format!("{base}/api/memory?q=morning+flights"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!mems["items"].as_array().unwrap().is_empty());

    let bad_mem = client
        .post(format!("{base}/api/memory"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "content": "my key is sk-or-v1-1234567890abcdef1234567890abcdef", "category": "fact" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_mem.status(), 400);

    // 4. Vault stores password encrypted and NEVER returns plaintext in GET /api/vault
    let v_add = client
        .post(format!("{base}/api/vault"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "domain": "github.com", "label": "GitHub", "username": "amr", "password": "UltraSecretPassword123!" }))
        .send()
        .await
        .unwrap();
    assert_eq!(v_add.status(), 200);
    let v_list = client
        .get(format!("{base}/api/vault"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(v_list.contains("github.com"));
    assert!(!v_list.contains("UltraSecretPassword123!"));

    // 5. Friends & Bots 1-paste ac1_ invite roundtrip
    let inv: Value = client
        .post(format!("{base}/api/peers/invite"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "label": "Alice" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let code = inv["invite_code"].as_str().unwrap();
    assert!(code.starts_with("ac1_"));

    let acc: Value = client
        .post(format!("{base}/api/peers/accept"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({ "invite_code": code, "nickname": "Alice's Bot" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(acc["ok"], true);

    // 6. Health Doctor + Redacted Debug Bundle export
    let doc: Value = client
        .get(format!("{base}/api/doctor"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!doc["checks"].as_array().unwrap().is_empty());

    let exp: Value = client
        .post(format!("{base}/api/doctor/export"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(exp["report"].as_str().unwrap().contains("anu_bot_version"));

    // 7. Health Doctor 1-click backup creates a real rolling backup
    let bak: Value = client
        .post(format!("{base}/api/doctor/backup"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bak["ok"], true);

    // 8. Schedules UI friendly expressions + watcher intervals work end-to-end
    let r_add: Value = client
        .post(format!("{base}/api/schedules/routine"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({
            "name": "Morning Brief",
            "schedule": "Every day at 9:00 AM",
            "prompt": "Summarize my day",
            "timezone": "America/New_York"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(r_add["ok"], true);

    let w_add: Value = client
        .post(format!("{base}/api/schedules/watcher"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({
            "name": "Inbox Watch",
            "target": "email: invoice",
            "interval": "Every 30 minutes",
            "action": "Notify me"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(w_add["ok"], true);

    let scheds: Value = client
        .get(format!("{base}/api/schedules"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(scheds["routines"].as_array().unwrap().len(), 1);
    assert_eq!(
        scheds["watchers"][0]["interval"],
        "Safety check-in every 30m"
    );

    // 9. Specialist sub-bot instructions round-trip + delete works
    let sb: Value = client
        .post(format!("{base}/api/peers/sub-bot"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({
            "name": "Travel Planner",
            "specialty": "Flights & Hotels",
            "instructions": "Prefer direct morning flights"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sb_id = sb["id"].as_str().unwrap();
    let peers: Value = client
        .get(format!("{base}/api/peers"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        peers["sub_bots"][0]["instructions"],
        "Prefer direct morning flights"
    );
    let del_sb: Value = client
        .delete(format!("{base}/api/peers/sub-bot/{sb_id}"))
        .header("X-CSRF-Token", &csrf)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(del_sb["ok"], true);

    // 10. AI discovery never emits bogus "installed-default" model
    let disc: Value = client
        .get(format!("{base}/api/ai/discover"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    for tool in disc["tools"].as_array().unwrap() {
        assert!(
            tool["default_model"].is_null(),
            "discovered tools must not emit bogus 'installed-default' model"
        );
    }
}

#[tokio::test]
async fn two_navi_profiles_round_trip_pause_revoke_and_reject_replay() {
    let (a, csrf_a, _a) = spawn_test_server().await;
    let (b, csrf_b, _b) = spawn_test_server().await;
    let client = reqwest::Client::new();
    let create = client
        .post(format!("{a}/api/peers/invite"))
        .header("X-CSRF-Token", &csrf_a)
        .json(&json!({"label":"Sam","auto_reply":true}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let id_a = create["peer_id"].as_str().unwrap();
    let connect =
        || {
            client.post(format!("{b}/api/peers/accept")).header("X-CSRF-Token",&csrf_b)
        .json(&json!({"nickname":"Alex","invite_code":create["invite_code"],"auto_reply":true}))
        };
    let accepted = connect()
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let id_b = accepted["peer"]["id"].as_str().unwrap();
    assert_eq!(connect().send().await.unwrap().status(), 400);
    async fn wait_for(c: &reqwest::Client, base: &str, status: &str, messages: usize) -> Value {
        for _ in 0..150 {
            let list = c
                .get(format!("{base}/api/peers"))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap();
            assert_eq!(list["peers"].as_array().unwrap().len(), 1);
            let peer = &list["peers"][0];
            if peer["status"] == status && peer["messages"].as_array().unwrap().len() == messages {
                return peer.clone();
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("expected {status} with {messages} messages");
    }
    wait_for(&client, &a, "online", 0).await;
    wait_for(&client, &b, "online", 0).await;
    let send = || {
        client.post(format!("{a}/api/peers/{id_a}/send")).header("X-CSRF-Token",&csrf_a)
        .json(&json!({"message":"What time works? sk-1234567890abcdefghij1234","notify":["wrong-alias"]}))
    };
    send().send().await.unwrap().error_for_status().unwrap();
    let first = wait_for(&client, &a, "online", 2).await;
    let second = wait_for(&client, &b, "online", 2).await;
    assert_eq!(first["messages"][1]["role"], "peer");
    assert_eq!(second["messages"][1]["role"], "bot");
    assert!(
        first["messages"][1]["content"]
            .as_str()
            .unwrap()
            .contains("What time works?")
    );
    assert!(!second.to_string().contains("1234567890abcdefghij"));
    let pause = |paused: bool| {
        client
            .post(format!("{b}/api/peers/{id_b}/trust"))
            .header("X-CSRF-Token", &csrf_b)
            .json(&json!({"trust_level":"ask","paused":paused}))
    };
    pause(true)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    wait_for(&client, &a, "pending", 2).await;
    assert_eq!(send().send().await.unwrap().status(), 400);
    pause(false)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    wait_for(&client, &a, "online", 2).await;
    send().send().await.unwrap().error_for_status().unwrap();
    wait_for(&client, &b, "online", 3).await;
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    wait_for(&client, &a, "online", 3).await;
    // Manual messages don't create an unending AI turn or exhaust the eight-turn budget.
    for count in 4..=12 {
        send().send().await.unwrap().error_for_status().unwrap();
        wait_for(&client, &b, "online", count).await;
    }
    client
        .delete(format!("{a}/api/peers/{id_a}"))
        .header("X-CSRF-Token", &csrf_a)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    wait_for(&client, &b, "offline", 12).await;
    assert!(connect().send().await.unwrap().status().is_client_error());
}
