import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { AddonItem, BootstrapResponse } from "../api/types";
import { AiSetupPanel } from "../components/AiSetupPanel";
import { TelegramSetupCard } from "../components/TelegramSetupCard";
import { WhatsAppSetupCard } from "../components/WhatsAppSetupCard";

interface ConnectionsScreenProps {
  bootstrap: BootstrapResponse;
  onRefreshBootstrap: () => Promise<void>;
  onOpenWizard: () => void;
  onOpenAddons: () => void;
}

export function ConnectionsScreen({
  bootstrap,
  onRefreshBootstrap,
  onOpenWizard,
  onOpenAddons,
}: ConnectionsScreenProps) {
  const [emailAddon, setEmailAddon] = useState<AddonItem | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await api.getAddons();
        if (!active) return;
        const found = (res.addons ?? []).find(
          (a) =>
            a.id === "email_calendar" ||
            a.name.toLowerCase().includes("email"),
        );
        setEmailAddon(found ?? null);
      } catch {
        // Optional status card; keep graceful fallback
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="stack">
      <header className="row-between">
        <div>
          <h1>Connections</h1>
          <p className="muted">
            Manage your AI model, WhatsApp, Telegram, and Email & Calendar.
          </p>
        </div>
        <button type="button" className="btn" onClick={onOpenWizard}>
          Run Guided Setup
        </button>
      </header>

      <AiSetupPanel
        currentPrimary={bootstrap.primary_ai}
        currentBackup={bootstrap.backup_ai}
        onSaved={() => void onRefreshBootstrap()}
      />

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

      <article className="card row-between">
        <div>
          <h3>Email & Calendar</h3>
          <p className="muted small">
            {emailAddon?.enabled
              ? emailAddon.status || "Email & Calendar add-on is enabled."
              : "Not enabled yet. Turn it on in + Add-ons whenever you want Navi to check mail or calendar events."}
          </p>
        </div>
        <div className="button-row">
          <span
            className={`badge ${
              emailAddon?.enabled ? "badge-green" : "badge-muted"
            }`}
          >
            {emailAddon?.enabled ? "Enabled" : "Off"}
          </span>
          <button type="button" className="btn" onClick={onOpenAddons}>
            Manage in + Add-ons
          </button>
        </div>
      </article>
    </div>
  );
}
