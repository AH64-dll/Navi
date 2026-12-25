import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { streamChatRun } from "../api/sse";
import type {
  ApprovalDecision,
  ChatCard,
  ChatMessage,
  InterruptedRun,
  SetupCardData,
  StreamEvent,
} from "../api/types";
import { ChatCardRenderer } from "../components/ChatCards";

import {friendDraft, type FriendDraft} from "../friends";
interface ChatScreenProps {
  onFriend: (draft: FriendDraft) => void;
  onOpenLiveView: () => void;
  onNavigateSetupTarget: (target: SetupCardData["target"]) => void;
}

const CONVERSATION_ID = "main";

function parseCustomCard(event: StreamEvent): ChatCard | null {
  const payload = event.value ?? {};
  const kind =
    event.name || (typeof payload.kind === "string" ? payload.kind : "");

  const id =
    typeof payload.id === "string"
      ? payload.id
      : `card-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  if (kind === "approval_card") {
    return {
      kind: "approval_card",
      id,
      title:
        typeof payload.title === "string" ? payload.title : "Approval Needed",
      summary:
        typeof payload.summary === "string"
          ? payload.summary
          : "Navi wants your permission before continuing.",
      action_preview:
        typeof payload.action_preview === "string"
          ? payload.action_preview
          : undefined,
    };
  }

  if (kind === "question_card") {
    const rawOptions = Array.isArray(payload.options) ? payload.options : [];
    const options = rawOptions.filter(
      (item): item is string => typeof item === "string",
    );
    return {
      kind: "question_card",
      id,
      question:
        typeof payload.question === "string"
          ? payload.question
          : "Please choose an option:",
      options,
      allow_custom:
        typeof payload.allow_custom === "boolean"
          ? payload.allow_custom
          : true,
    };
  }

  if (kind === "setup_card") {
    const target =
      payload.target === "wizard" || payload.target === "addons"
        ? payload.target
        : "connections";
    return {
      kind: "setup_card",
      id,
      title:
        typeof payload.title === "string" ? payload.title : "Finish Connecting",
      description:
        typeof payload.description === "string"
          ? payload.description
          : "Connect a service to unlock this feature.",
      target,
      cta_label:
        typeof payload.cta_label === "string" ? payload.cta_label : undefined,
    };
  }

  if (kind === "live_view_card") {
    return {
      kind: "live_view_card",
      id,
      title:
        typeof payload.title === "string"
          ? payload.title
          : "Live Workspace Active",
      description:
        typeof payload.description === "string"
          ? payload.description
          : "Navi is working in its live browser & desktop view.",
      active: typeof payload.active === "boolean" ? payload.active : true,
    };
  }

  return null;
}

export function ChatScreen({
  onFriend,
  onOpenLiveView,
  onNavigateSetupTarget,
}: ChatScreenProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [interruptedRuns, setInterruptedRuns] = useState<InterruptedRun[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [recoveringId, setRecoveringId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeMessageIdRef = useRef<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  async function loadHistory() {
    setLoadingHistory(true);
    setError("");
    try {
      const data = await api.getChatHistory(CONVERSATION_ID);
      setMessages(data.messages ?? []);
      setInterruptedRuns(data.interrupted_runs ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load chat history.",
      );
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    void loadHistory();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, liveStatus]);

  function handleStreamEvent(event: StreamEvent) {
    switch (event.type) {
      case "RUN_STARTED": {
        if (event.runId) {
          setActiveRunId(event.runId);
        }
        setLiveStatus("Thinking...");
        break;
      }

      case "STATE_DELTA": {
        if (event.status) {
          setLiveStatus(event.status);
        }
        break;
      }

      case "TEXT_MESSAGE_START": {
        const msgId =
          event.messageId || `assistant-${Date.now()}`;
        activeMessageIdRef.current = msgId;
        setMessages((prev) => {
          if (prev.some((m) => m.id === msgId)) return prev;
          return [
            ...prev,
            {
              id: msgId,
              role: "assistant",
              content: "",
              streaming: true,
            },
          ];
        });
        break;
      }

      case "TEXT_MESSAGE_CONTENT": {
        const delta = event.delta ?? "";
        if (!delta) break;
        const msgId =
          event.messageId ||
          activeMessageIdRef.current ||
          `assistant-${Date.now()}`;
        activeMessageIdRef.current = msgId;

        setMessages((prev) => {
          const exists = prev.some((m) => m.id === msgId);
          if (!exists) {
            return [
              ...prev,
              {
                id: msgId,
                role: "assistant",
                content: delta,
                streaming: true,
              },
            ];
          }
          return prev.map((m) =>
            m.id === msgId ? { ...m, content: m.content + delta } : m,
          );
        });
        break;
      }

      case "TEXT_MESSAGE_END": {
        const msgId = event.messageId || activeMessageIdRef.current;
        if (msgId) {
          setMessages((prev) =>
            prev.map((m) => (m.id === msgId ? { ...m, streaming: false } : m)),
          );
        }
        activeMessageIdRef.current = null;
        break;
      }

      case "CUSTOM": {
        const card = parseCustomCard(event);
        if (card) {
          setMessages((prev) => [
            ...prev,
            {
              id: `msg-${card.id}`,
              role: "assistant",
              content: "",
              card,
            },
          ]);
        }
        break;
      }

      case "RUN_FINISHED": {
        setRunning(false);
        setActiveRunId(null);
        setLiveStatus("");
        activeMessageIdRef.current = null;
        break;
      }

      case "RUN_ERROR": {
        const activeId = activeMessageIdRef.current;
        if (activeId) {
          setMessages((prev) =>
            prev.filter((m) => !(m.id === activeId && !m.content.trim() && !m.card)),
          );
        }
        setError(event.message || "Something went wrong while running this task.");
        setRunning(false);
        setActiveRunId(null);
        setLiveStatus("");
        activeMessageIdRef.current = null;
        break;
      }
    }
  }

  async function sendMessageText(text: string) {
    const trimmed = text.trim();
    if (!trimmed || running) return;
    const draft = friendDraft(trimmed);
    if (draft) { onFriend(draft); return; }

    setError("");
    setRunning(true);
    setLiveStatus("Starting...");
    activeMessageIdRef.current = null;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamChatRun({
        conversationId: CONVERSATION_ID,
        message: trimmed,
        signal: controller.signal,
        onEvent: handleStreamEvent,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setLiveStatus("Stopped.");
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Lost connection to Navi while streaming the reply.",
        );
      }
    } finally {
      setRunning(false);
      setActiveRunId(null);
      setLiveStatus("");
      abortRef.current = null;
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const toSend = input;
    setInput("");
    await sendMessageText(toSend);
  }

  async function handleStop() {
    abortRef.current?.abort();
    setLiveStatus("Stopping...");
    try {
      await api.stopChat({
        conversation_id: CONVERSATION_ID,
        run_id: activeRunId ?? undefined,
      });
    } catch {
      // Stream already aborted locally
    } finally {
      setRunning(false);
      setActiveRunId(null);
      setLiveStatus("");
    }
  }

  async function handleRecover(runId: string, action: "resume" | "cancel") {
    setRecoveringId(runId);
    setError("");
    setNotice("");
    try {
      const res = await api.recoverChat({
        conversation_id: CONVERSATION_ID,
        run_id: runId,
        action,
      });
      if (res.message) {
        setNotice(res.message);
      }
      setInterruptedRuns((prev) => prev.filter((r) => r.run_id !== runId));
      await loadHistory();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not update the interrupted task.",
      );
    } finally {
      setRecoveringId(null);
    }
  }

  function handleApprovalDecided(cardId: string, decision: ApprovalDecision) {
    setMessages((prev) =>
      prev.map((m) =>
        m.card && m.card.kind === "approval_card" && m.card.id === cardId
          ? { ...m, card: { ...m.card, decision } }
          : m,
      ),
    );
  }

  function handleQuestionAnswered(cardId: string, answer: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.card && m.card.kind === "question_card" && m.card.id === cardId
          ? { ...m, card: { ...m.card, answered: answer } }
          : m,
      ),
    );
    void sendMessageText(answer);
  }

  return (
    <section className="chat-layout">
      {interruptedRuns.length > 0 && (
        <div className="recovery-banner stack" role="status">
          {interruptedRuns.map((run) => (
            <div key={run.run_id} className="row-between">
              <div>
                <strong>Interrupted task found</strong>
                <p className="small muted">{run.summary}</p>
              </div>
              <div className="button-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={recoveringId === run.run_id}
                  onClick={() => void handleRecover(run.run_id, "resume")}
                >
                  Resume
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={recoveringId === run.run_id}
                  onClick={() => void handleRecover(run.run_id, "cancel")}
                >
                  Cancel
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}

      <div className="chat-messages" aria-live="polite">
        {loadingHistory ? (
          <p className="muted">Loading conversation...</p>
        ) : messages.length === 0 ? (
          <div className="card stack">
            <h2>Say hi to Navi</h2>
            <p className="muted">
              Ask a question, set up a daily routine, or have Navi help with a
              task on your computer.
            </p>
            <div className="button-row">
              <button
                type="button"
                className="btn"
                onClick={() => void sendMessageText("Hi Navi! What can you help me with?")}
              >
                What can you help me with?
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void sendMessageText("Give me a quick morning briefing.")}
              >
                Morning briefing
              </button>
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <article
              key={msg.id}
              className={`msg ${
                msg.role === "user" ? "msg-user" : "msg-assistant"
              }`}
            >
              <div className="msg-author small muted">
                {msg.role === "user" ? "You" : "Navi"}
              </div>
              {msg.content && (
                <div className="msg-text">{msg.content}</div>
              )}
              {msg.card && (
                <ChatCardRenderer
                  card={msg.card}
                  onApprovalDecided={handleApprovalDecided}
                  onQuestionAnswered={handleQuestionAnswered}
                  onOpenSetupTarget={onNavigateSetupTarget}
                  onOpenLiveView={onOpenLiveView}
                />
              )}
            </article>
          ))
        )}
        <div ref={endRef} />
      </div>

      {running && (
        <div className="live-status-bar" role="status">
          <span className="small">{liveStatus || "Working..."}</span>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleStop()}
          >
            Stop
          </button>
        </div>
      )}

      <form className="chat-composer" onSubmit={(e) => void handleSubmit(e)}>
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (input.trim() && !running) {
                const next = input;
                setInput("");
                void sendMessageText(next);
              }
            }
          }}
          placeholder="Message Navi or try “Ask Sam’s bot what time works tomorrow”"
          disabled={running}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={running || !input.trim()}
        >
          Send
        </button>
      </form>
    </section>
  );
}
