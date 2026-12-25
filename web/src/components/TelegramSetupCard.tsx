import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ChannelStatus, TelegramConnectResponse } from "../api/types";
import { QrDisplay } from "./QrDisplay";

interface TelegramSetupCardProps {
  status: ChannelStatus;
  onUpdated: () => void;
}

export function TelegramSetupCard({
  status,
  onUpdated,
}: TelegramSetupCardProps) {
  const [botfatherReply, setBotfatherReply] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [claim, setClaim] = useState<TelegramConnectResponse | null>(null);
  const [polling, setPolling] = useState(false);
  const [linkedInfo, setLinkedInfo] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!polling || status.connected) return;

    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const res = await api.getTelegramStatus();
          if (res.connected) {
            setPolling(false);
            setLinkedInfo(
              res.bot_username
                ? `Connected to @${res.bot_username.replace(/^@/, "")}!`
                : "Telegram is connected!",
            );
            onUpdated();
          }
        } catch {
          // Keep polling quietly on transient network hiccups
        }
      })();
    }, 2000);

    return () => window.clearInterval(timer);
  }, [polling, status.connected, onUpdated]);

  async function handleConnect(e: React.FormEvent) {
    e.preventDefault();
    if (!botfatherReply.trim()) {
      setError("Paste BotFather's reply message first.");
      return;
    }

    setConnecting(true);
    setError("");
    setLinkedInfo("");
    try {
      const res = await api.connectTelegram(botfatherReply.trim());
      setClaim(res);
      if (res.connected) {
        setPolling(false);
        setLinkedInfo(
          `Connected to @${res.bot_username.replace(/^@/, "")}!`,
        );
        onUpdated();
      } else {
        setPolling(true);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read BotFather's reply. Make sure you pasted the whole message.",
      );
    } finally {
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setError("");
    setLinkedInfo("");
    try {
      await api.disconnectTelegram();
      setPolling(false);
      setClaim(null);
      setLinkedInfo("Telegram disconnected.");
      onUpdated();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not disconnect Telegram.",
      );
    } finally {
      setDisconnecting(false);
    }
  }

  const botHandle = claim?.bot_username
    ? `@${claim.bot_username.replace(/^@/, "")}`
    : "@YourBot";

  return (
    <article className="card stack">
      <div className="row-between">
        <div>
          <h3>Telegram</h3>
          <p className="muted small">Connect in about 25 seconds.</p>
        </div>
        <div className="button-row">
          <span
            className={`badge ${status.connected ? "badge-green" : "badge-muted"}`}
          >
            {status.connected
              ? `Connected${status.bot_username ? ` (@${status.bot_username.replace(/^@/, "")})` : ""}`
              : "Not Connected"}
          </span>
          {status.connected && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
            >
              {disconnecting ? "Disconnecting..." : "Disconnect"}
            </button>
          )}
        </div>
      </div>

      <ol className="step-list small">
        <li>
          Open BotFather in Telegram and create a new bot (send{" "}
          <code>/newbot</code> and follow the prompts).
        </li>
        <li>Copy BotFather's entire reply message and paste it below.</li>
      </ol>

      <div>
        <a
          href="https://t.me/BotFather"
          target="_blank"
          rel="noopener noreferrer"
          className="btn"
        >
          Open @BotFather
        </a>
      </div>

      <form className="stack" onSubmit={(e) => void handleConnect(e)}>
        <label className="field">
          <span>Paste BotFather's entire reply</span>
          <textarea
            rows={4}
            value={botfatherReply}
            onChange={(e) => setBotfatherReply(e.target.value)}
            placeholder="Done! Congratulations on your new bot. You will find it at t.me/..."
          />
        </label>
        <div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={connecting}
          >
            {connecting ? "Connecting..." : "Connect Telegram Bot"}
          </button>
        </div>
      </form>

      {claim && !status.connected && (
        <div className="inset-box stack center-box">
          <h4>Finish Linking in Telegram</h4>
          <p className="small muted">
            Tap the button below or scan the QR code with your phone, then press{" "}
            <strong>Start</strong> in Telegram.
          </p>
          <a
            href={claim.claim_url}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary btn-large"
          >
            Open {botHandle} in Telegram
          </a>
          {claim.claim_qr_svg && (
            <QrDisplay
              svg={claim.claim_qr_svg}
              alt={`Scan to open ${botHandle} in Telegram`}
            />
          )}
          <p className="small muted">
            {polling
              ? "Waiting for you to tap Start in Telegram..."
              : "Link ready."}
          </p>
        </div>
      )}

      {linkedInfo && <p className="notice notice-ok">{linkedInfo}</p>}
      {error && <p className="notice notice-err">{error}</p>}
    </article>
  );
}
