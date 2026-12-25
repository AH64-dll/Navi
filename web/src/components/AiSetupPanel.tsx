import { useEffect, useState } from "react";
import { api } from "../api/client";
import type {
  AiSelection,
  AiSelectionInput,
  DiscoveredAiTool,
} from "../api/types";

interface AiSetupPanelProps {
  currentPrimary: AiSelection | null;
  currentBackup: AiSelection | null;
  onSaved: () => void;
  saveLabel?: string;
}

interface ProviderOption {
  id: string;
  label: string;
  placeholder: string;
}

const PROVIDERS: ProviderOption[] = [
  { id: "openrouter", label: "OpenRouter", placeholder: "sk-or-..." },
  { id: "anthropic", label: "Anthropic (Claude)", placeholder: "sk-ant-..." },
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "gemini", label: "Google Gemini", placeholder: "AIza..." },
  { id: "deepseek", label: "DeepSeek", placeholder: "sk-..." },
  { id: "groq", label: "Groq", placeholder: "gsk_..." },
  { id: "ollama", label: "Local Ollama (No Key Needed)", placeholder: "Leave blank" },
];

function detectProviderFromKey(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed.startsWith("sk-or-")) return "openrouter";
  if (trimmed.startsWith("sk-ant-")) return "anthropic";
  if (trimmed.startsWith("gsk_")) return "groq";
  if (trimmed.startsWith("sk-")) return "openai";
  if (trimmed.startsWith("AIza")) return "gemini";
  return null;
}

function providerLabel(providerId: string): string {
  return PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
}

export function AiSetupPanel({
  currentPrimary,
  currentBackup,
  onSaved,
  saveLabel = "Save AI Choice",
}: AiSetupPanelProps) {
  const [tools, setTools] = useState<DiscoveredAiTool[]>([]);
  const [loadingTools, setLoadingTools] = useState(true);
  const [discoverError, setDiscoverError] = useState("");

  const [toolTests, setToolTests] = useState<
    Record<string, { busy: boolean; ok?: boolean; message?: string }>
  >({});

  // Key form for primary AI
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState("openrouter");
  const [autoDetectedProvider, setAutoDetectedProvider] = useState<
    string | null
  >(null);
  const [modelName, setModelName] = useState("");
  const [testingKey, setTestingKey] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Optional backup AI
  const [showBackup, setShowBackup] = useState(Boolean(currentBackup));
  const [backupKind, setBackupKind] = useState<"none" | "tool" | "api_key">(
    currentBackup ? currentBackup.kind : "none",
  );
  const [backupToolId, setBackupToolId] = useState(
    currentBackup?.kind === "tool" ? currentBackup.id : "",
  );
  const [backupKey, setBackupKey] = useState("");
  const [backupProvider, setBackupProvider] = useState(
    currentBackup?.provider || "openrouter",
  );

  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  async function loadTools() {
    setLoadingTools(true);
    setDiscoverError("");
    try {
      const res = await api.discoverAi();
      setTools(res.tools ?? []);
    } catch (err) {
      setDiscoverError(
        err instanceof Error
          ? err.message
          : "Could not scan installed AI tools on this computer.",
      );
    } finally {
      setLoadingTools(false);
    }
  }

  useEffect(() => {
    void loadTools();
  }, []);

  function handleKeyInput(value: string) {
    setApiKey(value);
    setKeyTestResult(null);
    const detected = detectProviderFromKey(value);
    setAutoDetectedProvider(detected);
    if (detected) {
      setProvider(detected);
    }
  }

  function handleBackupKeyInput(value: string) {
    setBackupKey(value);
    const detected = detectProviderFromKey(value);
    if (detected) {
      setBackupProvider(detected);
    }
  }

  function buildBackupPayload(): AiSelectionInput | null {
    if (!showBackup || backupKind === "none") {
      return null;
    }
    if (backupKind === "tool" && backupToolId) {
      const matched = tools.find((t) => t.id === backupToolId);
      return {
        kind: "tool",
        tool_id: backupToolId,
        label: matched?.name ?? backupToolId,
      };
    }
    if (backupKind === "api_key" && backupKey.trim()) {
      return {
        kind: "api_key",
        provider: backupProvider,
        api_key: backupKey.trim(),
        label: `${providerLabel(backupProvider)} Key`,
      };
    }
    return null;
  }

  async function handleTestTool(toolId: string) {
    setToolTests((prev) => ({
      ...prev,
      [toolId]: { busy: true },
    }));
    try {
      const res = await api.testAiTool(toolId);
      const timing =
        typeof res.latency_ms === "number" ? ` (${res.latency_ms}ms)` : "";
      setToolTests((prev) => ({
        ...prev,
        [toolId]: {
          busy: false,
          ok: res.ok,
          message: `${res.message}${timing}`,
        },
      }));
    } catch (err) {
      setToolTests((prev) => ({
        ...prev,
        [toolId]: {
          busy: false,
          ok: false,
          message: err instanceof Error ? err.message : "Test failed.",
        },
      }));
    }
  }

  async function handleUseTool(tool: DiscoveredAiTool) {
    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      await api.selectAi({
        primary_ai: {
          kind: "tool",
          tool_id: tool.id,
          label: tool.name,
          model:
            tool.default_model && tool.default_model !== "installed-default"
              ? tool.default_model
              : undefined,
        },
        backup_ai: buildBackupPayload(),
        clear_backup: !showBackup || backupKind === "none",
      });
      setStatusMessage(`Now using ${tool.name} as your primary AI.`);
      onSaved();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not save AI selection.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleTestKey() {
    if (!apiKey.trim()) {
      setKeyTestResult({ ok: false, message: "Paste an API key first." });
      return;
    }
    setTestingKey(true);
    setKeyTestResult(null);
    try {
      const res = await api.testAiKey({
        provider,
        api_key: apiKey.trim(),
        model: modelName.trim() || undefined,
      });
      if (res.detected_provider) {
        setProvider(res.detected_provider);
      }
      const timing =
        typeof res.latency_ms === "number" ? ` (${res.latency_ms}ms)` : "";
      setKeyTestResult({
        ok: res.ok,
        message: `${res.message}${timing}`,
      });
    } catch (err) {
      setKeyTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "Could not verify key.",
      });
    } finally {
      setTestingKey(false);
    }
  }

  async function handleSaveKey(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim()) {
      setErrorMessage("Paste an API key or pick an installed tool above.");
      return;
    }
    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      await api.selectAi({
        primary_ai: {
          kind: "api_key",
          provider,
          api_key: apiKey.trim(),
          model: modelName.trim() || undefined,
          label: providerLabel(provider),
        },
        backup_ai: buildBackupPayload(),
        clear_backup: !showBackup || backupKind === "none",
      });
      setStatusMessage(`Saved ${providerLabel(provider)} as your primary AI.`);
      setApiKey("");
      onSaved();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not save AI key.",
      );
    } finally {
      setSaving(false);
    }
  }

  const detectedTools = tools.filter((t) => t.detected);
  const undetectedTools = tools.filter((t) => !t.detected);

  return (
    <section className="stack">
      {currentPrimary && (
        <div className="notice notice-ok">
          <strong>Current AI:</strong> {currentPrimary.label}
          {currentPrimary.model ? ` (${currentPrimary.model})` : ""}
          {currentBackup ? ` • Backup: ${currentBackup.label}` : ""}
        </div>
      )}

      <div className="card">
        <div className="row-between">
          <div>
            <h3>Ready on This Computer (1-Click)</h3>
            <p className="muted">
              Navi automatically checks for installed AI tools like OpenCode,
              Claude Code, Codex, Gemini CLI, Cursor, Antigravity, and Ollama.
            </p>
          </div>
          <button
            type="button"
            className="btn"
            onClick={() => void loadTools()}
            disabled={loadingTools}
          >
            {loadingTools ? "Scanning..." : "Scan Again"}
          </button>
        </div>

        {discoverError && <p className="notice notice-err">{discoverError}</p>}

        {loadingTools ? (
          <p className="muted">Looking for installed AI tools...</p>
        ) : detectedTools.length === 0 ? (
          <p className="muted">
            No local AI tools were detected automatically. You can paste any API
            key below.
          </p>
        ) : (
          <div className="card-grid">
            {detectedTools.map((tool) => {
              const testState = toolTests[tool.id];
              const isSelected =
                currentPrimary?.kind === "tool" &&
                currentPrimary.id === tool.id;
              return (
                <article
                  key={tool.id}
                  className={`tool-card tool-card-detected ${
                    isSelected ? "tool-card-selected" : ""
                  }`}
                >
                  <div className="row-between">
                    <strong>{tool.name}</strong>
                    <span className="badge badge-green">Detected</span>
                  </div>
                  <p className="muted small">
                    {tool.summary}
                    {tool.version ? ` • ${tool.version}` : ""}
                  </p>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn"
                      disabled={testState?.busy || saving}
                      onClick={() => void handleTestTool(tool.id)}
                    >
                      {testState?.busy ? "Testing..." : "Test"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={saving}
                      onClick={() => void handleUseTool(tool)}
                    >
                      {isSelected ? "Selected" : "Use This"}
                    </button>
                  </div>
                  {testState?.message && (
                    <p
                      className={`small ${
                        testState.ok ? "text-ok" : "text-err"
                      }`}
                    >
                      {testState.message}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {undetectedTools.length > 0 && (
          <details className="details-block">
            <summary className="muted small">
              Not installed on this computer ({undetectedTools.length})
            </summary>
            <ul className="plain-list small muted">
              {undetectedTools.map((t) => (
                <li key={t.id}>
                  {t.name} — {t.summary}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <form className="card stack" onSubmit={(e) => void handleSaveKey(e)}>
        <div>
          <h3>Or Paste Any API Key</h3>
          <p className="muted">
            Paste a key from OpenRouter, Anthropic, OpenAI, or Google Gemini.
            Navi detects the provider automatically.
          </p>
        </div>

        <label className="field">
          <span>API Key</span>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => handleKeyInput(e.target.value)}
            placeholder="Paste key (e.g. sk-or-..., sk-ant-..., sk-..., or AIza...)"
            autoComplete="off"
          />
        </label>

        <div className="form-row">
          <label className="field">
            <span>
              Provider{" "}
              {autoDetectedProvider ? (
                <em className="text-ok">
                  (auto-detected: {providerLabel(autoDetectedProvider)})
                </em>
              ) : null}
            </span>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Model (optional)</span>
            <input
              type="text"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder="Leave blank for recommended default"
            />
          </label>
        </div>

        {keyTestResult && (
          <p
            className={`notice ${
              keyTestResult.ok ? "notice-ok" : "notice-err"
            }`}
          >
            {keyTestResult.message}
          </p>
        )}

        <div className="subsection">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showBackup}
              onChange={(e) => {
                setShowBackup(e.target.checked);
                if (!e.target.checked) setBackupKind("none");
                else if (backupKind === "none") {
                  setBackupKind(detectedTools.length > 0 ? "tool" : "api_key");
                }
              }}
            />
            <span>Add an optional Backup AI (used if your main AI is busy)</span>
          </label>

          {showBackup && (
            <div className="stack inset-box">
              <div className="button-row">
                <label className="radio-inline">
                  <input
                    type="radio"
                    name="backup-kind"
                    checked={backupKind === "tool"}
                    onChange={() => setBackupKind("tool")}
                  />
                  <span>Installed Tool</span>
                </label>
                <label className="radio-inline">
                  <input
                    type="radio"
                    name="backup-kind"
                    checked={backupKind === "api_key"}
                    onChange={() => setBackupKind("api_key")}
                  />
                  <span>Backup API Key</span>
                </label>
              </div>

              {backupKind === "tool" ? (
                <label className="field">
                  <span>Backup Tool</span>
                  <select
                    value={backupToolId}
                    onChange={(e) => setBackupToolId(e.target.value)}
                  >
                    <option value="">Choose an installed tool...</option>
                    {detectedTools.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="form-row">
                  <label className="field">
                    <span>Backup API Key</span>
                    <input
                      type="password"
                      value={backupKey}
                      onChange={(e) => handleBackupKeyInput(e.target.value)}
                      placeholder="Paste backup key"
                      autoComplete="off"
                    />
                  </label>
                  <label className="field">
                    <span>Backup Provider</span>
                    <select
                      value={backupProvider}
                      onChange={(e) => setBackupProvider(e.target.value)}
                    >
                      {PROVIDERS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="button-row">
          <button
            type="button"
            className="btn"
            disabled={testingKey || saving}
            onClick={() => void handleTestKey()}
          >
            {testingKey ? "Testing Key..." : "Test Key"}
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving..." : saveLabel}
          </button>
        </div>

        {statusMessage && <p className="notice notice-ok">{statusMessage}</p>}
        {errorMessage && <p className="notice notice-err">{errorMessage}</p>}
      </form>
    </section>
  );
}
