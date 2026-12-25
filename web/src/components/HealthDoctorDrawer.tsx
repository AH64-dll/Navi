import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { DoctorCheck, DoctorResponse, NavSection } from "../api/types";

interface HealthDoctorDrawerProps {
  open: boolean;
  onClose: () => void;
  onActionTaken: () => void;
  onNavigate?: (section: NavSection) => void;
  onOpenWizard?: () => void;
}

function levelLabel(level: DoctorCheck["level"]): string {
  switch (level) {
    case "green":
      return "Healthy";
    case "yellow":
      return "Needs Attention";
    case "red":
      return "Action Needed";
  }
}

export function HealthDoctorDrawer({
  open,
  onClose,
  onActionTaken,
  onNavigate,
  onOpenWizard,
}: HealthDoctorDrawerProps) {
  const [report, setReport] = useState<DoctorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportedText, setExportedText] = useState("");
  const [exportNotice, setExportNotice] = useState("");

  async function loadDoctor() {
    setLoading(true);
    setError("");
    try {
      const data = await api.getDoctor();
      setReport(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not run health checks right now.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      void loadDoctor();
    }
  }, [open]);

  if (!open) {
    return null;
  }

  async function copyCommand(id: string, cmd: string) {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setError("Could not copy automatically. Please copy the command manually.");
    }
  }

  async function handleExport() {
    setExporting(true);
    setExportNotice("");
    setError("");
    try {
      const res = await api.exportDoctorReport();
      setExportedText(res.report);
      const blob = new Blob([res.report], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.filename || "anu-bot-safe-debug-report.txt";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setExportNotice("Safe debug report downloaded (keys and passwords stripped).");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not export safe debug report.",
      );
    } finally {
      setExporting(false);
    }
  }

  async function handleFixAction(check: DoctorCheck) {
    setError("");
    setActionNotice("");
    if (check.fix_action === "open_connections") {
      onNavigate?.("connections");
      return;
    }
    if (check.fix_action === "open_wizard") {
      onOpenWizard?.();
      return;
    }
    if (check.fix_action === "backup_now") {
      try {
        const res = await api.createDoctorBackup();
        setActionNotice(res.message || "Backup created successfully.");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not create backup.");
      }
      onActionTaken();
      await loadDoctor();
      return;
    }
    if (check.fix_command) {
      await copyCommand(check.id, check.fix_command);
      return;
    }
    onActionTaken();
    await loadDoctor();
  }

  return (
    <div className="drawer-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="drawer"
        aria-label="Health Doctor"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-header">
          <div>
            <h2>Health Doctor</h2>
            <p className="muted small">
              Plain-English checks for your AI, messaging apps, and local setup.
            </p>
          </div>
          <div className="button-row">
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void loadDoctor()}
            >
              {loading ? "Checking..." : "Re-check"}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </header>

        <div className="drawer-body stack">
          {actionNotice && <p className="notice notice-ok">{actionNotice}</p>}
          {error && <p className="notice notice-err">{error}</p>}

          {loading && !report && (
            <p className="muted">Running health checks...</p>
          )}

          {report && report.checks.length === 0 && (
            <p className="notice notice-ok">Everything looks healthy.</p>
          )}

          {report?.checks.map((check) => (
            <article
              key={check.id}
              className={`doctor-card doctor-${check.level} stack`}
            >
              <div className="row-between">
                <strong>{check.title}</strong>
                <span className={`badge badge-${check.level}`}>
                  {levelLabel(check.level)}
                </span>
              </div>
              <p className="small">
                <strong>What happened:</strong> {check.what_happened}
              </p>
              <p className="small muted">
                <strong>Why:</strong> {check.why}
              </p>
              {check.fix_command && (
                <div className="command-box">
                  <code>{check.fix_command}</code>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void copyCommand(check.id, check.fix_command ?? "")
                    }
                  >
                    {copiedId === check.id ? "Copied" : "Copy Fix"}
                  </button>
                </div>
              )}
              {check.fix_label && (
                <div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleFixAction(check)}
                  >
                    {check.fix_label}
                  </button>
                </div>
              )}
            </article>
          ))}

          <div className="subsection stack">
            <button
              type="button"
              className="btn"
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              {exporting ? "Preparing Report..." : "Export Safe Debug Report"}
            </button>
            {exportNotice && <p className="notice notice-ok">{exportNotice}</p>}
            {exportedText && (
              <details className="details-block">
                <summary className="small muted">Preview exported report</summary>
                <pre className="code-snippet">{exportedText}</pre>
              </details>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
