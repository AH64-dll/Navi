import type { BootstrapResponse } from "../api/types";

interface TopBarProps {
  bootstrap: BootstrapResponse | null;
  onOpenLiveView: () => void;
  onOpenDoctor: () => void;
}

export function TopBar({
  bootstrap,
  onOpenLiveView,
  onOpenDoctor,
}: TopBarProps) {
  const waConnected = bootstrap?.channels.whatsapp.connected ?? false;
  const tgConnected = bootstrap?.channels.telegram.connected ?? false;
  const doctorLevel = bootstrap?.doctor_summary.status ?? "green";
  const issueCount = bootstrap?.doctor_summary.issues_count ?? 0;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <strong className="brand-title">Navi Connect</strong>
        <div className="connection-pills" aria-label="Messaging connections">
          <span
            className={`pill ${waConnected ? "pill-ok" : "pill-muted"}`}
            title={
              waConnected ? "WhatsApp is connected" : "WhatsApp not connected"
            }
          >
            <span className={`dot ${waConnected ? "dot-green" : "dot-gray"}`} />
            WhatsApp
          </span>
          <span
            className={`pill ${tgConnected ? "pill-ok" : "pill-muted"}`}
            title={
              tgConnected ? "Telegram is connected" : "Telegram not connected"
            }
          >
            <span className={`dot ${tgConnected ? "dot-green" : "dot-gray"}`} />
            Telegram
          </span>
        </div>
      </div>

      <div className="topbar-actions">
        <button type="button" className="btn" onClick={onOpenLiveView}>
          Live View
        </button>
        <button type="button" className="btn" onClick={onOpenDoctor}>
          <span
            className={`dot ${
              doctorLevel === "green"
                ? "dot-green"
                : doctorLevel === "yellow"
                  ? "dot-yellow"
                  : "dot-red"
            }`}
          />
          Health Doctor{issueCount > 0 ? ` (${issueCount})` : ""}
        </button>
      </div>
    </header>
  );
}
