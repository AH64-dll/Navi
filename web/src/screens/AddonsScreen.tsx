import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { AddonItem, SafetyPreset } from "../api/types";

const SAFETY_PRESETS: Array<{
  id: SafetyPreset;
  title: string;
  description: string;
}> = [
  {
    id: "safe_default",
    title: "Safe Default",
    description:
      "Recommended for everyday use. Navi handles safe reading automatically and asks before sending messages, spending money, or changing files.",
  },
  {
    id: "ask_before_acting",
    title: "Ask Before Acting",
    description:
      "Extra cautious. Navi checks with you before running tools or taking actions outside Chat.",
  },
  {
    id: "trusted_workspace",
    title: "Trusted Workspace",
    description:
      "Lets Navi work faster on files and tasks in your chosen workspace while still asking before sensitive actions.",
  },
];

const DEFAULT_ADDONS: AddonItem[] = [
  {
    id: "browser_desktop",
    name: "Browser & Desktop Engine",
    description:
      "Lets Navi open websites and desktop apps inside an isolated workspace you can watch live.",
    enabled: false,
  },
  {
    id: "monid_social",
    name: "Monid Free Social Data",
    description:
      "Look up public social trends and profiles without paying for extra API plans.",
    enabled: false,
  },
  {
    id: "email_calendar",
    name: "Email & Calendar",
    description:
      "Read summaries of your inbox and check upcoming calendar events.",
    enabled: false,
  },
  {
    id: "mcp_apps",
    name: "App Integrations (Local Plugins & Optional Composio)",
    description:
      "Connect local plugins and third-party productivity apps when you need them.",
    enabled: false,
  },
  {
    id: "cloud_burst",
    name: "Cloud Sandbox Burst (Optional)",
    description:
      "Run heavier background tasks in a temporary cloud workspace when your computer is busy.",
    enabled: false,
  },
  {
    id: "imessage",
    name: "iMessage",
    description: "Chat with Navi from Apple Messages on supported Macs.",
    enabled: false,
  },
];

function mergeAddons(remote: AddonItem[]): AddonItem[] {
  if (!remote.length) {
    return DEFAULT_ADDONS;
  }
  const byId = new Map(remote.map((item) => [item.id, item]));
  const merged = DEFAULT_ADDONS.map((fallback) => {
    const serverItem = byId.get(fallback.id);
    if (!serverItem) return fallback;
    byId.delete(fallback.id);
    return {
      ...fallback,
      ...serverItem,
    };
  });
  for (const extra of byId.values()) {
    merged.push(extra);
  }
  return merged;
}

export function AddonsScreen() {
  const [safetyPreset, setSafetyPreset] =
    useState<SafetyPreset>("safe_default");
  const [addons, setAddons] = useState<AddonItem[]>(DEFAULT_ADDONS);
  const [loading, setLoading] = useState(true);
  const [savingPreset, setSavingPreset] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function loadAddons() {
    setLoading(true);
    setError("");
    try {
      const res = await api.getAddons();
      if (res.safety_preset) {
        setSafetyPreset(res.safety_preset);
      }
      setAddons(mergeAddons(res.addons ?? []));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load safety rules and add-ons.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAddons();
  }, []);

  async function handleSelectPreset(preset: SafetyPreset) {
    setSafetyPreset(preset);
    setSavingPreset(true);
    setError("");
    setNotice("");
    try {
      await api.setSafetyPreset(preset);
      const label =
        SAFETY_PRESETS.find((p) => p.id === preset)?.title ?? preset;
      setNotice(`Safety rules updated to ${label}.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update safety rules.",
      );
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleToggleAddon(addon: AddonItem) {
    const nextEnabled = !addon.enabled;
    setTogglingId(addon.id);
    setError("");
    setNotice("");
    try {
      await api.toggleAddon(addon.id, nextEnabled);
      setAddons((prev) =>
        prev.map((item) =>
          item.id === addon.id ? { ...item, enabled: nextEnabled } : item,
        ),
      );
      setNotice(
        nextEnabled ? `Enabled ${addon.name}.` : `Turned off ${addon.name}.`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Could not update ${addon.name}.`,
      );
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div className="stack">
      <header className="row-between">
        <div>
          <h1>+ Add-ons</h1>
          <p className="muted">
            Choose your safety rules and turn optional capabilities on only when
            you want them.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void loadAddons()}
        >
          Refresh
        </button>
      </header>

      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}

      <section className="card stack">
        <h2>Safety Rules</h2>
        <p className="small muted">
          Pick how often Navi asks for your approval before taking actions.
        </p>

        <div className="stack">
          {SAFETY_PRESETS.map((preset) => (
            <label key={preset.id} className="radio-card">
              <input
                type="radio"
                name="safety-preset"
                checked={safetyPreset === preset.id}
                disabled={savingPreset}
                onChange={() => void handleSelectPreset(preset.id)}
              />
              <div>
                <strong>{preset.title}</strong>
                <p className="small muted">{preset.description}</p>
              </div>
            </label>
          ))}
        </div>
      </section>

      <section className="card stack">
        <h2>Optional Add-ons</h2>
        <p className="small muted">
          All add-ons stay turned off and isolated until you switch them on.
        </p>

        <div className="card-grid">
          {addons.map((addon) => (
            <article key={addon.id} className="inset-box stack">
              <div className="row-between">
                <strong>{addon.name}</strong>
                <span
                  className={`badge ${
                    addon.enabled ? "badge-green" : "badge-muted"
                  }`}
                >
                  {addon.enabled ? "On" : "Off"}
                </span>
              </div>
              <p className="small muted">{addon.description}</p>
              {addon.status && <p className="small">{addon.status}</p>}
              <div>
                <button
                  type="button"
                  className={`btn ${addon.enabled ? "" : "btn-primary"}`}
                  disabled={togglingId === addon.id}
                  onClick={() => void handleToggleAddon(addon)}
                >
                  {togglingId === addon.id
                    ? "Updating..."
                    : addon.enabled
                      ? "Turn Off"
                      : "Turn On"}
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
