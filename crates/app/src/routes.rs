//! Axum HTTP API, AG-UI SSE streaming endpoint, and `rust-embed` single-binary React UI.

use std::convert::Infallible;
use std::time::Duration;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::middleware;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{Duration as ChronoDuration, Utc};
use futures_util::stream::Stream;
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use uuid::Uuid;

use anu_brains::BrainDriver;
use anu_brains::byok::{ByokDriver, ByokProvider, detect_provider_from_key};
use anu_brains::discovery::discover_installed_tools_async;
use anu_brains::harness::{HarnessDriver, HarnessKind};
use anu_channels::whatsapp::WhatsAppAccessMode;
use anu_core::doctor::{CheckStatus, build_redacted_debug_bundle};

use anu_core::policy::SafetyPreset;
use anu_core::security::loopback_security_middleware;
use anu_runtime::agent::{RuntimeEvent, TurnInput, is_cancelled_error};
use anu_runtime::skills::AgentRole;
use anu_runtime::wakes::compute_next_run_epoch;
use anu_sandbox::addons::default_addons;

use crate::state::{AppState, SavedAiSelection};

#[derive(RustEmbed)]
#[folder = "../../web/dist"]
struct EmbeddedWebAssets;

pub fn build_router(state: AppState) -> Router {
    let sec = state.security.clone();

    Router::new()
        .route("/api/bootstrap", get(api_bootstrap))
        .route("/api/setup/complete", post(api_setup_complete))
        .route("/api/ai/discover", get(api_ai_discover))
        .route("/api/ai/test-tool", post(api_ai_test_tool))
        .route("/api/ai/test-key", post(api_ai_test_key))
        .route("/api/ai/select", post(api_ai_select))
        .route("/api/channels/whatsapp/status", get(api_wa_status))
        .route("/api/channels/whatsapp/start-qr", post(api_wa_start_qr))
        .route("/api/channels/whatsapp/start-code", post(api_wa_start_code))
        .route("/api/channels/whatsapp/access", post(api_wa_access))
        .route(
            "/api/channels/whatsapp/approve-sender",
            post(api_wa_approve_sender),
        )
        .route("/api/channels/whatsapp/disconnect", post(api_wa_disconnect))
        .route("/api/channels/telegram/status", get(api_tg_status))
        .route("/api/channels/telegram/connect", post(api_tg_connect))
        .route("/api/channels/telegram/disconnect", post(api_tg_disconnect))
        .route("/api/chat/history", get(api_chat_history))
        .route("/api/ag-ui/run", post(api_ag_ui_run))
        .route("/api/chat/stop", post(api_chat_stop))
        .route("/api/chat/recover", post(api_chat_recover))
        .route("/api/approvals/{id}", post(api_approval_decide))
        .route("/api/schedules", get(api_schedules_list))
        .route("/api/schedules/routine", post(api_schedules_add_routine))
        .route("/api/schedules/watcher", post(api_schedules_add_watcher))
        .route("/api/schedules/{kind}/{id}", delete(api_schedules_delete))
        .route("/api/peers", get(api_peers_list))
        .route("/api/peers/invite", post(api_peers_invite))
        .route("/api/peers/accept", post(api_peers_accept))
        .route("/api/peers/{id}/trust", post(api_peers_trust))
        .route("/api/peers/{id}/send", post(api_peers_send))
        .route("/api/peers/{id}", delete(api_peers_delete))
        .route("/api/peers/sub-bot", post(api_peers_add_sub_bot))
        .route("/api/peers/sub-bot/{id}", delete(api_peers_delete_sub_bot))
        .route("/api/memory", get(api_memory_list).post(api_memory_add))
        .route("/api/memory/{id}", delete(api_memory_delete))
        .route("/api/vault", get(api_vault_list).post(api_vault_add))
        .route("/api/vault/{id}", delete(api_vault_delete))
        .route("/api/addons", get(api_addons_list))
        .route("/api/addons/toggle", post(api_addons_toggle))
        .route("/api/safety/preset", post(api_safety_preset))
        .route("/api/doctor", get(api_doctor))
        .route("/api/doctor/backup", post(api_doctor_backup))
        .route("/api/doctor/export", post(api_doctor_export))
        .route("/api/sandbox/live-view", get(api_live_view))
        .route("/api/sandbox/live-view/mode", post(api_live_view_mode))
        .route("/api/sandbox/novnc", get(crate::novnc::proxy_novnc_ws))
        .route(
            "/api/sandbox/novnc/{*path}",
            get(crate::novnc::proxy_novnc_asset),
        )
        .route(
            "/api/sandbox/snapshot",
            get(crate::novnc::api_sandbox_snapshot),
        )
        .fallback(serve_embedded_ui)
        .layer(middleware::from_fn_with_state(
            sec,
            loopback_security_middleware,
        ))
        .with_state(state)
}

async fn serve_embedded_ui(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };

    if let Some(file) = EmbeddedWebAssets::get(path) {
        return asset_response(path, file.data.into_owned());
    }
    if let Some(index) = EmbeddedWebAssets::get("index.html") {
        return asset_response("index.html", index.data.into_owned());
    }
    (
        StatusCode::OK,
        "Anu Bot is running. Build web/dist to embed the UI.",
    )
        .into_response()
}

fn asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "application/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".json") {
        "application/json"
    } else {
        "application/octet-stream"
    };
    let mut resp = (StatusCode::OK, bytes).into_response();
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    resp
}

fn map_health(status: &CheckStatus) -> &'static str {
    match status {
        CheckStatus::Healthy => "green",
        CheckStatus::Warn => "yellow",
        CheckStatus::Error => "red",
    }
}

fn map_wa_policy_out(mode: &str) -> &'static str {
    match mode {
        "selected" => "selected_contacts",
        "approve_first" => "approve_unknown",
        _ => "just_me",
    }
}

fn map_wa_policy_in(policy: &str) -> WhatsAppAccessMode {
    match policy {
        "selected" | "selected_contacts" => WhatsAppAccessMode::Selected,
        "approve_first" | "approve_unknown" => WhatsAppAccessMode::ApproveFirst,
        _ => WhatsAppAccessMode::JustMe,
    }
}

async fn api_bootstrap(State(state): State<AppState>) -> Json<Value> {
    let setup_complete = state
        .store
        .get_setting("setup_complete")
        .ok()
        .flatten()
        .as_deref()
        == Some("1");
    let primary_ai = state.saved_ai("primary_ai");
    let backup_ai = state.saved_ai("backup_ai");
    let wa = state.whatsapp.status();
    let tg = state.telegram.status();
    let report = state.build_doctor_report();
    let issues = report
        .checks
        .iter()
        .filter(|c| c.status != CheckStatus::Healthy)
        .count();

    let pending_senders: Vec<Value> = wa
        .pending_senders
        .iter()
        .map(|s| {
            json!({
                "id": s.id,
                "display_name": format!("+{}", s.sender_key),
                "phone_preview": format!("+{}", s.sender_key),
                "last_message_preview": s.preview,
                "requested_at": s.seen_at,
            })
        })
        .collect();

    Json(json!({
        "csrf_token": state.security.csrf_token,
        "version": env!("CARGO_PKG_VERSION"),
        "setup_complete": setup_complete,
        "active_port": state.active_port,
        "primary_ai": primary_ai,
        "backup_ai": backup_ai,
        "channels": {
            "whatsapp": {
                "connected": wa.state == "connected",
                "label": wa.phone.clone().unwrap_or_else(|| "WhatsApp".into()),
                "account_name": wa.phone,
                "access_policy": map_wa_policy_out(&wa.access_mode),
                "allowed_contacts": wa.allowed_numbers,
                "pending_senders": pending_senders,
            },
            "telegram": {
                "connected": tg.state == "connected",
                "bot_username": tg.bot_username,
                "account_name": tg.owner_id,
            }
        },
        "doctor_summary": {
            "status": map_health(&report.overall),
            "issues_count": issues,
            "headline": if issues == 0 {
                "Everything looks healthy.".to_string()
            } else {
                format!("{issues} item(s) need attention.")
            }
        }
    }))
}

async fn api_setup_complete(State(state): State<AppState>) -> Json<Value> {
    let _ = state.store.set_setting("setup_complete", "1");
    Json(json!({ "ok": true, "setup_complete": true }))
}

async fn api_ai_discover() -> Json<Value> {
    let discovered = discover_installed_tools_async().await;
    let tools: Vec<Value> = discovered
        .into_iter()
        .map(|t| {
            json!({
                "id": t.id,
                "name": t.name,
                "detected": t.installed,
                "ready": t.ready,
                "summary": t.note,
                "version": t.version,
                "default_model": Value::Null
            })
        })
        .collect();
    Json(json!({ "tools": tools }))
}

#[derive(Deserialize)]
struct TestToolReq {
    tool_id: String,
}

async fn api_ai_test_tool(Json(req): Json<TestToolReq>) -> Json<Value> {
    if req.tool_id == "ollama" {
        let drv = ByokDriver::new(ByokProvider::Ollama, String::new(), None);
        return match drv.health_probe().await {
            Ok(msg) => Json(json!({ "ok": true, "message": msg })),
            Err(e) => Json(json!({ "ok": false, "message": e.to_string() })),
        };
    }
    let Some(kind) = HarnessKind::parse(&req.tool_id) else {
        return Json(json!({ "ok": false, "message": "Unknown AI tool." }));
    };
    let Some(drv) = HarnessDriver::discover(kind, None) else {
        return Json(
            json!({ "ok": false, "message": format!("{} is not installed.", kind.display_name()) }),
        );
    };
    match drv.health_probe().await {
        Ok(msg) => Json(json!({ "ok": true, "message": msg })),
        Err(e) => Json(json!({ "ok": false, "message": e.to_string() })),
    }
}

#[derive(Deserialize)]
struct TestKeyReq {
    api_key: String,
    provider: Option<String>,
    model: Option<String>,
}

async fn api_ai_test_key(Json(req): Json<TestKeyReq>) -> Json<Value> {
    let provider = req
        .provider
        .as_deref()
        .and_then(ByokProvider::parse)
        .unwrap_or_else(|| detect_provider_from_key(&req.api_key));
    let drv = ByokDriver::new(provider, req.api_key, req.model);
    match drv.health_probe().await {
        Ok(msg) => Json(json!({
            "ok": true,
            "detected_provider": provider.id(),
            "message": msg
        })),
        Err(e) => Json(json!({
            "ok": false,
            "detected_provider": provider.id(),
            "message": e.to_string()
        })),
    }
}

#[derive(Deserialize)]
struct AiSelectionReq {
    kind: String,
    tool_id: Option<String>,
    provider: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    label: Option<String>,
}

#[derive(Deserialize)]
struct SelectAiPayload {
    primary_ai: AiSelectionReq,
    #[serde(default)]
    backup_ai: Option<AiSelectionReq>,
    #[serde(default)]
    clear_backup: bool,
}

async fn api_ai_select(
    State(state): State<AppState>,
    Json(req): Json<SelectAiPayload>,
) -> (StatusCode, Json<Value>) {
    let save_slot = |sel: AiSelectionReq, meta_key: &str, secret_key: &str| -> SavedAiSelection {
        let id = sel
            .tool_id
            .clone()
            .or_else(|| sel.provider.clone())
            .unwrap_or_else(|| "openrouter".into());
        if let Some(ref key) = sel.api_key
            && !key.trim().is_empty()
        {
            let _ = state.store.set_encrypted_setting(secret_key, key.trim());
        }
        let clean_model = sel
            .model
            .filter(|m| !m.trim().is_empty() && m.trim() != "installed-default");
        let saved = SavedAiSelection {
            kind: sel.kind,
            id: id.clone(),
            label: sel.label.unwrap_or_else(|| id.clone()),
            provider: sel.provider,
            model: clean_model,
        };
        if let Ok(json_str) = serde_json::to_string(&saved) {
            let _ = state.store.set_setting(meta_key, &json_str);
        }
        saved
    };

    let primary = save_slot(req.primary_ai, "primary_ai", "primary_ai_key");
    let backup = if let Some(b) = req.backup_ai {
        Some(save_slot(b, "backup_ai", "backup_ai_key"))
    } else if req.clear_backup {
        let _ = state.store.delete_setting("backup_ai");
        let _ = state.store.delete_setting("backup_ai_key");
        None
    } else {
        state.saved_ai("backup_ai")
    };
    state.reload_brain_router();
    state.push_log(format!("Selected primary AI: {}", primary.label));

    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "primary_ai": primary,
            "backup_ai": backup
        })),
    )
}

// --- WhatsApp ---
async fn api_wa_status(State(state): State<AppState>) -> Json<Value> {
    let st = state.whatsapp.status();
    let pending_senders: Vec<Value> = st
        .pending_senders
        .iter()
        .map(|s| {
            json!({
                "id": s.id,
                "display_name": format!("+{}", s.sender_key),
                "phone_preview": format!("+{}", s.sender_key),
                "last_message_preview": s.preview,
                "requested_at": s.seen_at,
            })
        })
        .collect();
    Json(json!({
        "state": st.state,
        "connected": st.state == "connected",
        "phone": st.phone,
        "qr_svg": st.qr_svg,
        "expires_in_seconds": st.qr_expires_in_secs,
        "pairing_code": st.pair_code,
        "access_policy": map_wa_policy_out(&st.access_mode),
        "allowed_contacts": st.allowed_numbers,
        "pending_senders": pending_senders,
        "last_error": st.last_error,
    }))
}

async fn api_wa_start_qr(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    match state.whatsapp.start_qr_pairing().await {
        Ok(st) => {
            // Wait up to 3s for first QR SVG frame from WhatsApp Web
            for _ in 0..15 {
                let cur = state.whatsapp.status();
                if cur.qr_svg.is_some() || cur.state == "connected" {
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "qr_svg": cur.qr_svg.unwrap_or_default(),
                            "expires_in_seconds": cur.qr_expires_in_secs.unwrap_or(60),
                            "connected": cur.state == "connected",
                            "message": "Scan this QR code in WhatsApp -> Linked Devices."
                        })),
                    );
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            (
                StatusCode::OK,
                Json(json!({
                    "qr_svg": st.qr_svg.unwrap_or_default(),
                    "expires_in_seconds": 60,
                    "connected": st.state == "connected",
                    "message": "Connecting to WhatsApp to fetch QR code..."
                })),
            )
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

#[derive(Deserialize)]
struct WaCodeReq {
    country_code: String,
    phone_number: String,
}

async fn api_wa_start_code(
    State(state): State<AppState>,
    Json(req): Json<WaCodeReq>,
) -> (StatusCode, Json<Value>) {
    match state
        .whatsapp
        .start_phone_code_pairing(&req.country_code, &req.phone_number)
        .await
    {
        Ok((code, _st)) => (
            StatusCode::OK,
            Json(json!({
                "pairing_code": code,
                "expires_in_seconds": 160,
                "message": "Open WhatsApp -> Linked Devices -> Link with phone number instead, and enter this code."
            })),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

#[derive(Deserialize)]
struct WaAccessReq {
    policy: String,
    allowed_contacts: Option<Vec<String>>,
}

async fn api_wa_access(
    State(state): State<AppState>,
    Json(req): Json<WaAccessReq>,
) -> (StatusCode, Json<Value>) {
    match state
        .whatsapp
        .set_access_mode(map_wa_policy_in(&req.policy), req.allowed_contacts)
    {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

#[derive(Deserialize)]
struct WaApproveSenderReq {
    sender_id: String,
    decision: String,
}

async fn api_wa_approve_sender(
    State(state): State<AppState>,
    Json(req): Json<WaApproveSenderReq>,
) -> (StatusCode, Json<Value>) {
    let allow = req.decision == "approve";
    match state.whatsapp.approve_pending_sender(&req.sender_id, allow) {
        Ok(_) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_wa_disconnect(State(state): State<AppState>) -> Json<Value> {
    let _ = state.whatsapp.disconnect().await;
    Json(json!({ "ok": true }))
}

// --- Telegram ---
async fn api_tg_status(State(state): State<AppState>) -> Json<Value> {
    let st = state.telegram.status();
    Json(json!({
        "connected": st.state == "connected",
        "state": st.state,
        "bot_username": st.bot_username,
        "linked_account": st.owner_id,
        "claim_url": st.claim_url,
        "claim_qr_svg": st.claim_qr_svg,
        "message": st.last_error,
    }))
}

#[derive(Deserialize)]
struct TgConnectReq {
    botfather_reply: Option<String>,
    raw_input: Option<String>,
}

async fn api_tg_connect(
    State(state): State<AppState>,
    Json(req): Json<TgConnectReq>,
) -> (StatusCode, Json<Value>) {
    let input = req.botfather_reply.or(req.raw_input).unwrap_or_default();
    match state.telegram.connect_from_paste(&input).await {
        Ok(st) => (
            StatusCode::OK,
            Json(json!({
                "bot_username": st.bot_username.unwrap_or_default(),
                "claim_url": st.claim_url.unwrap_or_default(),
                "claim_qr_svg": st.claim_qr_svg.unwrap_or_default(),
                "connected": st.state == "connected",
                "message": "Bot verified! Tap 'Open in Telegram' and press Start to lock ownership to your account."
            })),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_tg_disconnect(State(state): State<AppState>) -> Json<Value> {
    let _ = state.telegram.disconnect();
    Json(json!({ "ok": true }))
}

// --- Chat & AG-UI SSE ---
#[derive(Deserialize)]
struct ChatHistoryQuery {
    conversation_id: Option<String>,
}

async fn api_chat_history(
    State(state): State<AppState>,
    Query(q): Query<ChatHistoryQuery>,
) -> Json<Value> {
    let cid = q.conversation_id.unwrap_or_else(|| "main".into());
    let msgs = state.store.list_messages(&cid, 100).unwrap_or_default();
    let interrupted = state
        .store
        .list_interrupted_runs(Some(&cid))
        .unwrap_or_default();
    let mapped_msgs: Vec<Value> = msgs
        .into_iter()
        .map(|m| {
            let card = m
                .card_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok());
            json!({
                "id": m.id,
                "role": m.role,
                "content": m.content,
                "created_at": m.created_at,
                "card": card
            })
        })
        .collect();
    Json(json!({
        "conversation_id": cid,
        "messages": mapped_msgs,
        "interrupted_runs": interrupted,
    }))
}

#[derive(Deserialize)]
struct AgUiRunReq {
    conversation_id: Option<String>,
    message: String,
}

async fn api_ag_ui_run(
    State(state): State<AppState>,
    Json(req): Json<AgUiRunReq>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let cid = req.conversation_id.unwrap_or_else(|| "main".into());
    let run_id = Uuid::new_v4().to_string();
    let msg_id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel::<Event>(32);

    let rt = state.runtime.clone();
    let user_msg = req.message;
    tokio::spawn(async move {
        let send_json = |tx: &mpsc::Sender<Event>, val: Value| {
            let tx = tx.clone();
            async move {
                let _ = tx.send(Event::default().data(val.to_string())).await;
            }
        };

        send_json(
            &tx,
            json!({ "type": "RUN_STARTED", "runId": run_id, "threadId": cid }),
        )
        .await;
        send_json(
            &tx,
            json!({ "type": "STATE_DELTA", "status": "Thinking..." }),
        )
        .await;

        let (ev_tx, mut ev_rx) = mpsc::channel::<RuntimeEvent>(16);
        let tx_fwd = tx.clone();
        let mid_fwd = msg_id.clone();
        let fwd = tokio::spawn(async move {
            let mut started_msg = false;
            while let Some(ev) = ev_rx.recv().await {
                match ev {
                    RuntimeEvent::Status { status } => {
                        let payload = json!({ "type": "STATE_DELTA", "status": status });
                        let _ = tx_fwd
                            .send(Event::default().data(payload.to_string()))
                            .await;
                    }
                    RuntimeEvent::TextDelta { delta } => {
                        if !started_msg {
                            started_msg = true;
                            let start_ev = json!({
                                "type": "TEXT_MESSAGE_START",
                                "messageId": mid_fwd,
                                "role": "assistant"
                            });
                            let _ = tx_fwd
                                .send(Event::default().data(start_ev.to_string()))
                                .await;
                        }
                        let payload = json!({
                            "type": "TEXT_MESSAGE_CONTENT",
                            "messageId": mid_fwd,
                            "delta": delta
                        });
                        let _ = tx_fwd
                            .send(Event::default().data(payload.to_string()))
                            .await;
                    }
                    RuntimeEvent::Card { name, value } => {
                        let payload = json!({ "type": "CUSTOM", "name": name, "value": value });
                        let _ = tx_fwd
                            .send(Event::default().data(payload.to_string()))
                            .await;
                    }
                }
            }
            started_msg
        });

        let res = rt
            .run_turn(
                TurnInput {
                    conversation_id: cid,
                    chat_scope: "private_dm".into(),
                    channel: "web".into(),
                    user_message: user_msg,
                    role: AgentRole::MainAgent,
                },
                Some(ev_tx),
            )
            .await;

        let started_msg = fwd.await.unwrap_or(false);
        if started_msg {
            send_json(
                &tx,
                json!({ "type": "TEXT_MESSAGE_END", "messageId": msg_id }),
            )
            .await;
        }

        match res {
            Ok(_) => {
                send_json(&tx, json!({ "type": "RUN_FINISHED", "runId": run_id })).await;
            }
            Err(e) if is_cancelled_error(&e) => {
                send_json(&tx, json!({ "type": "RUN_FINISHED", "runId": run_id })).await;
            }
            Err(e) => {
                send_json(
                    &tx,
                    json!({ "type": "RUN_ERROR", "message": e.to_string() }),
                )
                .await;
            }
        }
    });

    let stream = async_stream_from_rx(rx);
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(10)))
}

fn async_stream_from_rx(
    rx: mpsc::Receiver<Event>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|ev| (Ok(ev), rx))
    })
}

#[derive(Deserialize)]
struct StopReq {
    conversation_id: Option<String>,
}

async fn api_chat_stop(State(state): State<AppState>, Json(req): Json<StopReq>) -> Json<Value> {
    let cid = req.conversation_id.unwrap_or_else(|| "main".into());
    let stopped = state.runtime.cancel_conversation(&cid);
    Json(json!({ "ok": true, "stopped": stopped }))
}

#[derive(Deserialize)]
struct RecoverReq {
    run_id: String,
    action: String,
}

async fn api_chat_recover(
    State(state): State<AppState>,
    Json(req): Json<RecoverReq>,
) -> Json<Value> {
    let new_status = if req.action == "resume" {
        "completed"
    } else {
        "cancelled"
    };
    let _ = state.store.update_run_status(&req.run_id, new_status);
    Json(json!({
        "ok": true,
        "message": if req.action == "resume" {
            "Marked task ready to resume — send a follow-up to continue."
        } else {
            "Cancelled interrupted task cleanly."
        }
    }))
}

#[derive(Deserialize)]
struct ApprovalDecideReq {
    decision: String,
    answer: Option<String>,
}

async fn api_approval_decide(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<ApprovalDecideReq>,
) -> Json<Value> {
    let ok = state
        .runtime
        .resolve_approval(&id, &req.decision, req.answer.as_deref());
    Json(json!({ "ok": ok }))
}

// --- Schedules & Watchers ---
async fn api_schedules_list(State(state): State<AppState>) -> Json<Value> {
    let routines: Vec<Value> = state
        .store
        .list_routines()
        .unwrap_or_default()
        .into_iter()
        .map(|r| {
            json!({
                "id": r.id,
                "name": r.name,
                "schedule": r.schedule_expr,
                "prompt": r.prompt,
                "enabled": r.enabled,
                "next_run": chrono::DateTime::from_timestamp(r.next_run_epoch, 0)
                    .map(|d| d.to_rfc3339())
            })
        })
        .collect();
    let watchers: Vec<Value> = state
        .store
        .list_watchers()
        .unwrap_or_default()
        .into_iter()
        .map(|w| {
            json!({
                "id": w.id,
                "name": w.name,
                "target": format!("{}: {}", w.source, w.filter_expr),
                "interval": format!("Safety check-in every {}m", w.safety_checkin_secs / 60),
                "action": w.prompt,
                "enabled": w.active,
            })
        })
        .collect();
    let active_tasks: Vec<Value> = state
        .store
        .list_active_runs()
        .unwrap_or_default()
        .into_iter()
        .map(|t| {
            json!({
                "id": t.run_id,
                "name": t.summary,
                "status": t.status,
                "started_at": t.started_at
            })
        })
        .collect();
    Json(json!({
        "routines": routines,
        "watchers": watchers,
        "active_tasks": active_tasks
    }))
}

#[derive(Deserialize)]
struct AddRoutineReq {
    name: String,
    schedule: String,
    prompt: String,
    timezone: Option<String>,
}

async fn api_schedules_add_routine(
    State(state): State<AppState>,
    Json(req): Json<AddRoutineReq>,
) -> (StatusCode, Json<Value>) {
    let tz = req.timezone.unwrap_or_else(|| "UTC".into());
    let next_epoch = match compute_next_run_epoch(&req.schedule, &tz, Utc::now()) {
        Ok(e) => e,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": e.to_string() })),
            );
        }
    };
    match state
        .store
        .add_routine(&req.name, &req.prompt, &req.schedule, &tz, next_epoch)
    {
        Ok(id) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

#[derive(Deserialize)]
struct AddWatcherReq {
    name: String,
    target: String,
    interval: Option<String>,
    action: String,
}

async fn api_schedules_add_watcher(
    State(state): State<AppState>,
    Json(req): Json<AddWatcherReq>,
) -> (StatusCode, Json<Value>) {
    let (source, filter) = req
        .target
        .split_once(':')
        .map(|(s, f)| (s.trim(), f.trim()))
        .unwrap_or(("email", req.target.trim()));
    let checkin_secs = req
        .interval
        .as_deref()
        .map(parse_watcher_interval_secs)
        .unwrap_or(3600);
    match state
        .store
        .add_watcher(&req.name, source, filter, &req.action, checkin_secs)
    {
        Ok(id) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

fn parse_watcher_interval_secs(raw: &str) -> i64 {
    let s = raw.trim().to_ascii_lowercase();
    let trimmed = s.strip_prefix("every ").unwrap_or(&s).trim();
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    let Ok(n) = digits.parse::<i64>() else {
        return 3600;
    };
    let rest = trimmed[digits.len()..].trim();
    let secs = if rest.starts_with('h') {
        n * 3600
    } else if rest.starts_with('d') {
        n * 86400
    } else {
        n * 60
    };
    secs.clamp(300, 7 * 86400)
}

async fn api_schedules_delete(
    State(state): State<AppState>,
    AxumPath((kind, id)): AxumPath<(String, String)>,
) -> Json<Value> {
    let ok = match kind.as_str() {
        "routine" => state.store.delete_routine(&id).unwrap_or(false),
        "watcher" => state.store.delete_watcher(&id).unwrap_or(false),
        _ => state.store.update_run_status(&id, "cancelled").is_ok(),
    };
    Json(json!({ "ok": ok }))
}

// --- Friends & Bots (Imported Agent Connector Pairing) ---
async fn api_peers_list(State(state): State<AppState>) -> Json<Value> {
    let peers: Vec<Value> = state
        .store
        .list_peer_friends()
        .unwrap_or_default()
        .into_iter()
        .map(|f| {
            let live = state.peers.peer_runtime_state(&f.id, f.paused);
            json!({
                "id": f.id,
                "name": f.name,
                "status": live.status,
                "last_error": live.last_error,
                "trust_level": f.trust_level,
                "paused": f.paused,
                "messages": state.store.list_messages_scoped(&format!("peer:{}",f.id),&format!("peer_dm:{}",f.id),30).unwrap_or_default(),
                "relay": if f.hub_url.starts_with("https://") {"remote"} else {"local"}
            })
        })
        .collect();
    let sub_bots: Vec<Value> = state
        .store
        .list_sub_bots()
        .unwrap_or_default()
        .into_iter()
        .map(|b| {
            json!({
                "id": b.id,
                "name": b.name,
                "specialty": b.role,
                "instructions": b.instructions,
                "model": b.model
            })
        })
        .collect();
    let model_available = state
        .runtime
        .router
        .read()
        .unwrap()
        .as_ref()
        .is_some_and(|router| {
            router.primary.supports_peer_text()
                || router
                    .backup
                    .as_ref()
                    .is_some_and(|b| b.supports_peer_text())
        });
    Json(json!({ "peers": peers, "sub_bots": sub_bots, "text_model_available": model_available }))
}

#[derive(Deserialize)]
struct PeerInviteReq {
    label: Option<String>,
    #[serde(default)]
    online: bool,
    #[serde(default)]
    auto_reply: bool,
}

async fn api_peers_invite(
    State(state): State<AppState>,
    Json(req): Json<PeerInviteReq>,
) -> (StatusCode, Json<Value>) {
    let name = req
        .label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Friend".into());
    match state
        .peers
        .invite(name.trim(), req.online, req.auto_reply)
        .await
    {
        Ok((id, code)) => (
            StatusCode::OK,
            Json(
                json!({"peer_id":id,"invite_code":code,"expires_at":(Utc::now()+ChronoDuration::minutes(5)).to_rfc3339()}),
            ),
        ),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"error":e.to_string()})),
        ),
    }
}

#[derive(Deserialize)]
struct PeerAcceptReq {
    invite_code: String,
    nickname: Option<String>,
    #[serde(default)]
    auto_reply: bool,
}

async fn api_peers_accept(
    State(state): State<AppState>,
    Json(req): Json<PeerAcceptReq>,
) -> (StatusCode, Json<Value>) {
    let invalid = || {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"Use a complete, fresh ac1_ invitation."})),
        )
    };
    if req.invite_code.len() > 2048 {
        return invalid();
    }
    let Ok(bundle) = protocol::PairingBundle::decode(&req.invite_code) else {
        return invalid();
    };
    let name = req
        .nickname
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Friend".into());
    match state
        .peers
        .accept(name.trim(), &bundle, req.auto_reply)
        .await
    {
        Ok(id) => (
            StatusCode::OK,
            Json(json!({"ok":true,"peer":{"id":id,"name":name,"status":"connecting"}})),
        ),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":e.to_string()})),
        ),
    }
}

#[derive(Deserialize)]
struct PeerTrustReq {
    trust_level: String,
    paused: Option<bool>,
}

async fn api_peers_trust(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PeerTrustReq>,
) -> Json<Value> {
    if !matches!(req.trust_level.as_str(), "ask" | "limited") {
        return Json(json!({"ok":false}));
    }
    let ok = state
        .store
        .update_peer_friend(&id, &req.trust_level, req.paused)
        .unwrap_or(false);
    if ok && let Some(paused) = req.paused {
        state.peers.set_paused(&id, paused).await;
    }
    Json(json!({ "ok": ok }))
}

#[derive(Deserialize)]
struct PeerSendReq {
    message: String,
    #[serde(default)]
    notify: Vec<String>,
}

async fn api_peers_send(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PeerSendReq>,
) -> (StatusCode, Json<Value>) {
    match state.peers.send_message(&id, req.message, req.notify).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_peers_delete(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Json<Value> {
    state.peers.purge_peer_credentials(&id);
    let ok = state.store.delete_peer_friend(&id).unwrap_or(false);
    Json(json!({ "ok": ok }))
}

#[derive(Deserialize)]
struct AddSubBotReq {
    name: String,
    specialty: String,
    instructions: Option<String>,
    model: Option<String>,
}

async fn api_peers_add_sub_bot(
    State(state): State<AppState>,
    Json(req): Json<AddSubBotReq>,
) -> Json<Value> {
    let instructions = req
        .instructions
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&req.specialty);
    let id = state
        .store
        .add_sub_bot(
            &req.name,
            &req.specialty,
            instructions,
            req.model.as_deref(),
        )
        .unwrap_or_default();
    Json(json!({ "ok": !id.is_empty(), "id": id }))
}

async fn api_peers_delete_sub_bot(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Json<Value> {
    let ok = state.store.delete_sub_bot(&id).unwrap_or(false);
    Json(json!({ "ok": ok }))
}

// --- Memory & Vault ---
#[derive(Deserialize)]
struct MemoryQuery {
    q: Option<String>,
}

async fn api_memory_list(
    State(state): State<AppState>,
    Query(q): Query<MemoryQuery>,
) -> Json<Value> {
    let items = state
        .store
        .search_memories(q.q.as_deref().unwrap_or(""), 50)
        .unwrap_or_default();
    Json(json!({ "items": items }))
}

#[derive(Deserialize)]
struct AddMemoryReq {
    content: String,
    category: Option<String>,
}

async fn api_memory_add(
    State(state): State<AppState>,
    Json(req): Json<AddMemoryReq>,
) -> (StatusCode, Json<Value>) {
    match state
        .store
        .add_memory(&req.content, req.category.as_deref().unwrap_or("note"))
    {
        Ok(Some(id)) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Ok(None) => (
            StatusCode::BAD_REQUEST,
            Json(
                json!({ "error": "Memory was skipped because it looks like a secret/password or duplicates an existing note." }),
            ),
        ),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_memory_delete(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Json<Value> {
    let ok = state.store.delete_memory(&id).unwrap_or(false);
    Json(json!({ "ok": ok }))
}

async fn api_vault_list(State(state): State<AppState>) -> Json<Value> {
    let items = state.store.list_vault_meta().unwrap_or_default();
    Json(json!({ "items": items }))
}

#[derive(Deserialize)]
struct AddVaultReq {
    domain: String,
    label: String,
    username: String,
    password: String,
}

async fn api_vault_add(
    State(state): State<AppState>,
    Json(req): Json<AddVaultReq>,
) -> (StatusCode, Json<Value>) {
    match state
        .store
        .put_vault_entry(&req.label, &req.domain, &req.username, &req.password)
    {
        Ok(id) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_vault_delete(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Json<Value> {
    let ok = state.store.delete_vault_entry(&id).unwrap_or(false);
    Json(json!({ "ok": ok }))
}

// --- Add-ons, Safety Rules, Doctor & Live View ---
async fn api_addons_list(State(state): State<AppState>) -> Json<Value> {
    let safety_preset = state
        .store
        .get_setting("safety_preset")
        .ok()
        .flatten()
        .unwrap_or_else(|| "safe_default".into());
    let mut addons = default_addons();
    for a in &mut addons {
        let key = format!("addon_{}_enabled", a.id);
        if state.store.get_setting(&key).ok().flatten().as_deref() == Some("1") {
            a.enabled = true;
            a.status = "ready".into();
        }
    }
    Json(json!({
        "safety_preset": safety_preset,
        "addons": addons
    }))
}

#[derive(Deserialize)]
struct ToggleAddonReq {
    id: String,
    enabled: bool,
}

async fn api_addons_toggle(
    State(state): State<AppState>,
    Json(req): Json<ToggleAddonReq>,
) -> Json<Value> {
    let key = format!("addon_{}_enabled", req.id);
    let _ = state
        .store
        .set_setting(&key, if req.enabled { "1" } else { "0" });
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct SafetyPresetReq {
    preset: String,
}

async fn api_safety_preset(
    State(state): State<AppState>,
    Json(req): Json<SafetyPresetReq>,
) -> Json<Value> {
    let preset = SafetyPreset::parse(&req.preset);
    let _ = state.store.set_setting("safety_preset", preset.as_str());
    state.runtime.policy.write().unwrap().preset = preset;
    Json(json!({ "ok": true }))
}

async fn api_doctor(State(state): State<AppState>) -> Json<Value> {
    let report = state.build_doctor_report();
    let checks: Vec<Value> = report
        .checks
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "title": c.title,
                "level": map_health(&c.status),
                "what_happened": c.summary,
                "why": c.why,
                "fix_command": c.fix_command,
                "fix_label": c.fix_label,
                "fix_action": c.fix_action
            })
        })
        .collect();
    Json(json!({
        "overall": map_health(&report.overall),
        "checked_at": report.checked_at,
        "checks": checks
    }))
}

async fn api_doctor_backup(State(state): State<AppState>) -> (StatusCode, Json<Value>) {
    match state.store.create_rolling_backup() {
        Ok(path) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "message": format!("Backup saved to {}", path.file_name().and_then(|s| s.to_str()).unwrap_or("backups/"))
            })),
        ),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn api_doctor_export(State(state): State<AppState>) -> Json<Value> {
    let report = state.build_doctor_report();
    let bundle = build_redacted_debug_bundle(&report, &state.recent_logs());
    Json(json!({
        "filename": format!("anu-bot-debug-{}.json", Utc::now().format("%Y%m%d-%H%M%S")),
        "report": bundle
    }))
}

fn build_live_view_json(st: &anu_sandbox::tier2::LiveViewStatus) -> Value {
    let mode = match st.mode.as_str() {
        "takeover" => "control",
        "watch" => "watch",
        _ => "stopped",
    };
    let preview_url = if st.active && st.novnc_ready {
        let view_only = if mode == "control" { 0 } else { 1 };
        Some(format!(
            "/api/sandbox/novnc/vnc.html?autoconnect=1&resize=scale&path=api/sandbox/novnc&view_only={view_only}"
        ))
    } else {
        None
    };
    let snapshot_url = if st.active && st.last_screenshot_b64.is_some() {
        Some(format!(
            "/api/sandbox/snapshot?t={}",
            Utc::now().timestamp_millis()
        ))
    } else {
        None
    };
    json!({
        "active": st.active,
        "mode": mode,
        "novnc_ready": st.novnc_ready,
        "preview_url": preview_url,
        "snapshot_url": snapshot_url,
        "status_text": st.message.clone().unwrap_or_else(|| "Engine sleeping (0 MB RAM).".into()),
        "active_app": st.container_engine.clone().unwrap_or_else(|| "Not installed".into())
    })
}

async fn api_live_view(State(state): State<AppState>) -> Json<Value> {
    let st = state.tier2.live_view_status();
    Json(build_live_view_json(&st))
}

#[derive(Deserialize)]
struct LiveViewModeReq {
    mode: String,
}

async fn api_live_view_mode(
    State(state): State<AppState>,
    Json(req): Json<LiveViewModeReq>,
) -> (StatusCode, Json<Value>) {
    let mapped = match req.mode.as_str() {
        "control" => "takeover",
        "watch" => "watch",
        _ => "stop",
    };
    match state.tier2.set_live_view_mode_async(mapped).await {
        Ok(st) => (StatusCode::OK, Json(build_live_view_json(&st))),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}
