import { useState } from "react";
import { api } from "../api/client";
import type {
  ApprovalCardData,
  ApprovalDecision,
  ChatCard,
  LiveViewCardData,
  QuestionCardData,
  SetupCardData,
} from "../api/types";

interface ChatCardRendererProps {
  card: ChatCard;
  onApprovalDecided: (cardId: string, decision: ApprovalDecision) => void;
  onQuestionAnswered: (cardId: string, answer: string) => void;
  onOpenSetupTarget: (target: SetupCardData["target"]) => void;
  onOpenLiveView: () => void;
}

function ApprovalCard({
  card,
  onDecided,
}: {
  card: ApprovalCardData;
  onDecided: (decision: ApprovalDecision) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function decide(decision: ApprovalDecision) {
    setBusy(true);
    setError("");
    try {
      await api.decideApproval(card.id, decision);
      onDecided(decision);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not send your decision.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="inline-card inline-card-warn stack">
      <div className="row-between">
        <strong>{card.title || "Approval Needed"}</strong>
        {card.decision && (
          <span className="badge badge-muted">
            {card.decision === "allow_once"
              ? "Allowed Once"
              : card.decision === "allow_always"
                ? "Allowed Always"
                : "Denied"}
          </span>
        )}
      </div>
      <p>{card.summary}</p>
      {card.action_preview && (
        <pre className="code-snippet">{card.action_preview}</pre>
      )}
      {!card.decision && (
        <div className="button-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void decide("allow_once")}
          >
            Allow Once
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void decide("allow_always")}
          >
            Allow Always
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => void decide("deny")}
          >
            Deny
          </button>
        </div>
      )}
      {error && <p className="text-err small">{error}</p>}
    </div>
  );
}

function QuestionCard({
  card,
  onAnswer,
}: {
  card: QuestionCardData;
  onAnswer: (answer: string) => void;
}) {
  const [customReply, setCustomReply] = useState("");

  function submitCustom(e: React.FormEvent) {
    e.preventDefault();
    if (!customReply.trim()) return;
    onAnswer(customReply.trim());
    setCustomReply("");
  }

  return (
    <div className="inline-card stack">
      <strong>Quick Question</strong>
      <p>{card.question}</p>
      {card.answered ? (
        <p className="small muted">Answered: {card.answered}</p>
      ) : (
        <>
          {card.options.length > 0 && (
            <div className="button-row">
              {card.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="btn"
                  onClick={() => onAnswer(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
          {card.allow_custom !== false && (
            <form className="inline-form" onSubmit={submitCustom}>
              <input
                type="text"
                value={customReply}
                onChange={(e) => setCustomReply(e.target.value)}
                placeholder="Or type your answer..."
              />
              <button type="submit" className="btn btn-primary">
                Reply
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function SetupCard({
  card,
  onOpen,
}: {
  card: SetupCardData;
  onOpen: (target: SetupCardData["target"]) => void;
}) {
  return (
    <div className="inline-card stack">
      <strong>{card.title}</strong>
      <p className="muted">{card.description}</p>
      <div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onOpen(card.target)}
        >
          {card.cta_label || "Open Setup"}
        </button>
      </div>
    </div>
  );
}

function LiveViewCard({
  card,
  onOpenLiveView,
}: {
  card: LiveViewCardData;
  onOpenLiveView: () => void;
}) {
  return (
    <div className="inline-card stack">
      <div className="row-between">
        <strong>{card.title || "Live Workspace Preview"}</strong>
        {card.active && <span className="badge badge-green">Live</span>}
      </div>
      <p className="muted">{card.description}</p>
      <div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={onOpenLiveView}
        >
          Open Live View
        </button>
      </div>
    </div>
  );
}

export function ChatCardRenderer({
  card,
  onApprovalDecided,
  onQuestionAnswered,
  onOpenSetupTarget,
  onOpenLiveView,
}: ChatCardRendererProps) {
  switch (card.kind) {
    case "approval_card":
      return (
        <ApprovalCard
          card={card}
          onDecided={(decision) => onApprovalDecided(card.id, decision)}
        />
      );
    case "question_card":
      return (
        <QuestionCard
          card={card}
          onAnswer={(answer) => onQuestionAnswered(card.id, answer)}
        />
      );
    case "setup_card":
      return <SetupCard card={card} onOpen={onOpenSetupTarget} />;
    case "live_view_card":
      return <LiveViewCard card={card} onOpenLiveView={onOpenLiveView} />;
  }
}
