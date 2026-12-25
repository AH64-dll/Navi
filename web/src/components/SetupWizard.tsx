import { useState } from "react";
import { api } from "../api/client";
import type { BootstrapResponse } from "../api/types";
import { AiSetupPanel } from "./AiSetupPanel";
import { TelegramSetupCard } from "./TelegramSetupCard";
import { WhatsAppSetupCard } from "./WhatsAppSetupCard";

interface SetupWizardProps {
  bootstrap: BootstrapResponse;
  canDismiss: boolean;
  onRefreshBootstrap: () => Promise<void>;
  onCompleted: () => void;
  onDismiss: () => void;
}

export function SetupWizard({
  bootstrap,
  canDismiss,
  onRefreshBootstrap,
  onCompleted,
  onDismiss,
}: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState("");

  async function handleAiSaved() {
    await onRefreshBootstrap();
    setStep(2);
  }

  async function handleFinish() {
    setCompleting(true);
    setError("");
    try {
      await api.completeSetup();
      await onRefreshBootstrap();
      onCompleted();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not finish setup.",
      );
    } finally {
      setCompleting(false);
    }
  }

  return (
    <div className="wizard-shell">
      <div className="wizard-container stack">
        <header className="row-between">
          <div>
            <h1>Set Up Navi Connect</h1>
            <p className="muted">
              Get started in about 60 seconds — pick an AI, optionally link a
              messaging app, and say hi.
            </p>
          </div>
          {canDismiss && (
            <button type="button" className="btn" onClick={onDismiss}>
              Close
            </button>
          )}
        </header>

        <ol className="wizard-steps" aria-label="Setup steps">
          <li className={step === 1 ? "wizard-step-active" : step > 1 ? "wizard-step-done" : ""}>
            <button type="button" className="link-btn" onClick={() => setStep(1)}>
              1. Pick Your AI
            </button>
          </li>
          <li className={step === 2 ? "wizard-step-active" : step > 2 ? "wizard-step-done" : ""}>
            <button type="button" className="link-btn" onClick={() => setStep(2)}>
              2. Connect WhatsApp or Telegram
            </button>
          </li>
          <li className={step === 3 ? "wizard-step-active" : ""}>
            <button type="button" className="link-btn" onClick={() => setStep(3)}>
              3. Done! Say Hi
            </button>
          </li>
        </ol>

        {step === 1 && (
          <div className="stack">
            <AiSetupPanel
              currentPrimary={bootstrap.primary_ai}
              currentBackup={bootstrap.backup_ai}
              onSaved={() => void handleAiSaved()}
              saveLabel="Save & Continue"
            />
            {bootstrap.primary_ai && (
              <div className="row-end">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStep(2)}
                >
                  Continue to Messaging &rarr;
                </button>
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="stack">
            <div className="two-col">
              <WhatsAppSetupCard
                status={bootstrap.channels.whatsapp}
                onUpdated={() => void onRefreshBootstrap()}
              />
              <TelegramSetupCard
                status={bootstrap.channels.telegram}
                onUpdated={() => void onRefreshBootstrap()}
              />
            </div>

            <div className="row-between">
              <button type="button" className="btn" onClick={() => setStep(1)}>
                &larr; Back
              </button>
              <div className="button-row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setStep(3)}
                >
                  Skip for Now
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStep(3)}
                >
                  Continue &rarr;
                </button>
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <section className="card stack">
            <h2>Done! Say Hi</h2>
            <p className="muted">
              Navi Connect is ready on your computer. You can change your AI model or
              messaging apps anytime from Connections.
            </p>

            <dl className="summary-list">
              <div>
                <dt>Primary AI</dt>
                <dd>{bootstrap.primary_ai?.label ?? "Not selected yet"}</dd>
              </div>
              <div>
                <dt>Backup AI</dt>
                <dd>{bootstrap.backup_ai?.label ?? "None"}</dd>
              </div>
              <div>
                <dt>WhatsApp</dt>
                <dd>
                  {bootstrap.channels.whatsapp.connected
                    ? "Connected"
                    : "Not connected (can connect later)"}
                </dd>
              </div>
              <div>
                <dt>Telegram</dt>
                <dd>
                  {bootstrap.channels.telegram.connected
                    ? "Connected"
                    : "Not connected (can connect later)"}
                </dd>
              </div>
            </dl>

            {error && <p className="notice notice-err">{error}</p>}

            <div className="row-between">
              <button type="button" className="btn" onClick={() => setStep(2)}>
                &larr; Back
              </button>
              <button
                type="button"
                className="btn btn-primary btn-large"
                disabled={completing}
                onClick={() => void handleFinish()}
              >
                {completing ? "Opening Chat..." : "Done! Say Hi"}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
