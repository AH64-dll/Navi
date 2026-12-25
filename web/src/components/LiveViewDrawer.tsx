import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { LiveViewStatus } from "../api/types";

interface LiveViewDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function LiveViewDrawer({ open, onClose }: LiveViewDrawerProps) {
  const [status, setStatus] = useState<LiveViewStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyMode, setBusyMode] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const data = await api.getLiveView();
      setStatus(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load Live View status.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open]);

  if (!open) {
    return null;
  }

  async function changeMode(mode: "watch" | "control" | "stop") {
    setBusyMode(true);
    setError("");
    try {
      const next = await api.setLiveViewMode(mode);
      setStatus(next);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not change Live View mode.",
      );
    } finally {
      setBusyMode(false);
    }
  }

  const isControlling = status?.mode === "control";
  const isActive = status?.active ?? false;

  return (
    <div className="drawer-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="drawer drawer-wide"
        aria-label="Live View"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-header">
          <div>
            <h2>Live View</h2>
            <p className="muted small">
              Watch what Navi is doing in its private browser & desktop space, or
              step in to help.
            </p>
          </div>
          <div className="button-row">
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => void refresh()}
            >
              Refresh
            </button>
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </header>

        <div className="drawer-body stack">
          {error && <p className="notice notice-err">{error}</p>}

          <div className="row-between card">
            <div>
              <strong>
                {!isActive
                  ? "Engine Stopped"
                  : isControlling
                    ? "You Have Control"
                    : "Watch-Only Preview"}
              </strong>
              <p className="small muted">
                {status?.status_text ||
                  (isActive
                    ? "Live workspace is running."
                    : "Start a browser or desktop task in Chat, or enable the Browser & Desktop Engine in + Add-ons.")}
              </p>
            </div>
            <div className="button-row">
              {!isActive && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyMode}
                  onClick={() => void changeMode("watch")}
                >
                  Start Watch-Only
                </button>
              )}
              {isActive && !isControlling && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyMode}
                  onClick={() => void changeMode("control")}
                >
                  Take Control
                </button>
              )}
              {isActive && isControlling && (
                <button
                  type="button"
                  className="btn"
                  disabled={busyMode}
                  onClick={() => void changeMode("watch")}
                >
                  Back to Watch-Only
                </button>
              )}
              <button
                type="button"
                className="btn btn-danger"
                disabled={busyMode || !isActive}
                onClick={() => void changeMode("stop")}
              >
                Stop Engine
              </button>
            </div>
          </div>

          <div className="live-preview-box">
            {isActive && status?.preview_url ? (
              <iframe
                src={status.preview_url}
                title="Live View workspace preview"
                className={`live-iframe ${isControlling ? "" : "live-iframe-watch"}`}
              />
            ) : isActive && status?.snapshot_url ? (
              <img
                src={status.snapshot_url}
                alt="Live workspace snapshot"
                className="live-snapshot"
              />
            ) : (
              <div className="empty-preview">
                <p>No active screen preview right now.</p>
                <p className="small muted">
                  When Navi opens a website or desktop app for you, you can watch
                  it live right here.
                </p>
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
