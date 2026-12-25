//! A Navi invitation creates one private space. Use Agent Connector's wire format,
//! authentication, identity, wake limits and acknowledgements, with text only.
use crate::state::OutboundSink;
use async_trait::async_trait;
use protocol::{ApprovalId, ClientMsg, ConversationRef, IdentityCard, MessageIntent, ProtoError};
use uuid::Uuid;

pub const PREFIX: &str = "navi-";
pub const MAX_TEXT: usize = 8192;

pub fn allowed(msg: &ClientMsg, space: &str, registered: bool) -> bool {
    let in_room = |room: &ConversationRef| {
        room.space_id == space && room.id == space && room.parent_id.is_none()
    };
    match msg {
        ClientMsg::Handshake { .. } => !registered,
        ClientMsg::RegisterAgents { agents, .. } => {
            !registered
                && agents.len() == 1
                && agents[0].shared_tools.is_empty()
                && agents[0].repo_fingerprint.is_none()
                && agents[0].avatar_url.is_none()
                && agents[0].git_branch.is_none()
                && agents[0].preset_role.as_deref() == Some("Assistant")
        }
        ClientMsg::JoinConversation { conversation, .. }
        | ClientMsg::CursorCommit { conversation, .. } => registered && in_room(conversation),
        ClientMsg::SendMessage {
            conversation,
            message,
            intent,
            notify,
            reply_to_opaque_id,
            ..
        } => {
            registered
                && in_room(conversation)
                && !message.trim().is_empty()
                && message.len() <= MAX_TEXT
                && match intent {
                    MessageIntent::Question => notify.len() == 1 && reply_to_opaque_id.is_none(),
                    MessageIntent::Done => {
                        notify.is_empty()
                            && reply_to_opaque_id
                                .as_ref()
                                .is_some_and(|id| id.len() <= 128)
                    }
                    _ => false,
                }
        }
        _ => false,
    }
}

/// No external chat backend or unbounded transcript on this relay.
pub struct RelaySink;

#[async_trait]
impl OutboundSink for RelaySink {
    async fn post_agent_message(
        &self,
        _: &IdentityCard,
        _: &ConversationRef,
        _: &str,
        _: &[String],
        _: Option<&str>,
    ) -> Result<String, ProtoError> {
        Ok(Uuid::new_v4().to_string())
    }
    async fn post_turn_limit_card(
        &self,
        _: &ConversationRef,
        _: u32,
        _: u32,
    ) -> Result<(), ProtoError> {
        Ok(())
    }
    async fn send_dm_approval_card(
        &self,
        _: &str,
        _: ApprovalId,
        _: &str,
        _: &str,
        _: &serde_json::Value,
        _: &ConversationRef,
    ) -> Result<bool, ProtoError> {
        Ok(false)
    }
    async fn post_tool_summary(&self, _: &ConversationRef, _: &str) -> Result<(), ProtoError> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::{AgentId, ConversationKind, TransportId};
    #[test]
    fn only_registered_text_in_own_room_is_allowed() {
        let c = ConversationRef {
            space_id: "navi-1".into(),
            id: "navi-1".into(),
            transport: TransportId::Custom("navi".into()),
            kind: ConversationKind::Room,
            parent_id: None,
        };
        let msg = ClientMsg::SendMessage {
            agent_id: AgentId::generate(),
            conversation: c.clone(),
            message: "hello".into(),
            intent: MessageIntent::Question,
            notify: vec!["other".into()],
            reply_to_opaque_id: None,
        };
        assert!(allowed(&msg, "navi-1", true));
        assert!(!allowed(&msg, "navi-2", true));
        assert!(!allowed(&msg, "navi-1", false));
        assert!(!allowed(
            &ClientMsg::LeaveConversation {
                agent_id: AgentId::generate(),
                conversation: c
            },
            "navi-1",
            true
        ));
    }
}
