import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { SchedulesResponse } from "../api/types";

export function SchedulesScreen() {
  const [data, setData] = useState<SchedulesResponse>({
    routines: [],
    watchers: [],
    active_tasks: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Add routine form
  const [routineName, setRoutineName] = useState("");
  const [routineSchedule, setRoutineSchedule] = useState("Every day at 9:00 AM");
  const [routinePrompt, setRoutinePrompt] = useState("");
  const [savingRoutine, setSavingRoutine] = useState(false);

  // Add watcher form
  const [watcherName, setWatcherName] = useState("");
  const [watcherTarget, setWatcherTarget] = useState("");
  const [watcherInterval, setWatcherInterval] = useState("Every 30 minutes");
  const [watcherAction, setWatcherAction] = useState("");
  const [savingWatcher, setSavingWatcher] = useState(false);

  async function loadSchedules() {
    setLoading(true);
    setError("");
    try {
      const res = await api.getSchedules();
      setData({
        routines: res.routines ?? [],
        watchers: res.watchers ?? [],
        active_tasks: res.active_tasks ?? [],
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load schedules.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSchedules();
  }, []);

  async function handleAddRoutine(e: React.FormEvent) {
    e.preventDefault();
    if (!routineName.trim() || !routinePrompt.trim()) {
      setError("Enter a routine name and what Navi should do.");
      return;
    }
    setSavingRoutine(true);
    setError("");
    setNotice("");
    try {
      const browserTz =
        Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await api.addRoutine({
        name: routineName.trim(),
        schedule: routineSchedule.trim(),
        prompt: routinePrompt.trim(),
        timezone: browserTz,
      });
      setRoutineName("");
      setRoutinePrompt("");
      setNotice("Routine added.");
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add routine.");
    } finally {
      setSavingRoutine(false);
    }
  }

  async function handleAddWatcher(e: React.FormEvent) {
    e.preventDefault();
    if (!watcherName.trim() || !watcherTarget.trim() || !watcherAction.trim()) {
      setError("Fill out the watcher name, what to watch, and what to do.");
      return;
    }
    setSavingWatcher(true);
    setError("");
    setNotice("");
    try {
      await api.addWatcher({
        name: watcherName.trim(),
        target: watcherTarget.trim(),
        interval: watcherInterval.trim(),
        action: watcherAction.trim(),
      });
      setWatcherName("");
      setWatcherTarget("");
      setWatcherAction("");
      setNotice("Watcher added.");
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add watcher.");
    } finally {
      setSavingWatcher(false);
    }
  }

  async function handleDelete(kind: "routine" | "watcher" | "task", id: string) {
    setError("");
    setNotice("");
    try {
      await api.deleteSchedule(kind, id);
      setNotice("Removed.");
      await loadSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete item.");
    }
  }

  return (
    <div className="stack">
      <header className="row-between">
        <div>
          <h1>Schedules</h1>
          <p className="muted">
            Set up recurring routines, automatic watchers, and keep track of
            active background tasks.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void loadSchedules()}
        >
          Refresh
        </button>
      </header>

      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}

      <section className="card stack">
        <h2>Active Tasks ({data.active_tasks.length})</h2>
        {loading ? (
          <p className="muted">Loading...</p>
        ) : data.active_tasks.length === 0 ? (
          <p className="muted small">No active background tasks right now.</p>
        ) : (
          <div className="stack">
            {data.active_tasks.map((task) => (
              <div key={task.id} className="list-row">
                <div>
                  <strong>{task.name}</strong>
                  <p className="small muted">
                    {task.status}
                    {task.started_at ? ` • Started ${task.started_at}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleDelete("task", task.id)}
                >
                  Cancel
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="two-col">
        <section className="card stack">
          <h2>Routines ({data.routines.length})</h2>
          {data.routines.length === 0 ? (
            <p className="muted small">No routines yet.</p>
          ) : (
            <div className="stack">
              {data.routines.map((r) => (
                <div key={r.id} className="list-row">
                  <div>
                    <strong>{r.name}</strong>
                    <p className="small muted">
                      {r.schedule}
                      {r.next_run ? ` • Next: ${r.next_run}` : ""}
                    </p>
                    <p className="small">{r.prompt}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleDelete("routine", r.id)}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            className="subsection stack"
            onSubmit={(e) => void handleAddRoutine(e)}
          >
            <h3>Add Routine</h3>
            <label className="field">
              <span>Name</span>
              <input
                type="text"
                value={routineName}
                onChange={(e) => setRoutineName(e.target.value)}
                placeholder="Morning Briefing"
              />
            </label>
            <label className="field">
              <span>When to run</span>
              <input
                type="text"
                value={routineSchedule}
                onChange={(e) => setRoutineSchedule(e.target.value)}
                placeholder="Every day at 9:00 AM"
              />
            </label>
            <label className="field">
              <span>What Navi should do</span>
              <textarea
                rows={3}
                value={routinePrompt}
                onChange={(e) => setRoutinePrompt(e.target.value)}
                placeholder="Summarize my schedule and top reminders for today."
              />
            </label>
            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingRoutine}
              >
                {savingRoutine ? "Adding..." : "Add Routine"}
              </button>
            </div>
          </form>
        </section>

        <section className="card stack">
          <h2>Watchers ({data.watchers.length})</h2>
          {data.watchers.length === 0 ? (
            <p className="muted small">No watchers yet.</p>
          ) : (
            <div className="stack">
              {data.watchers.map((w) => (
                <div key={w.id} className="list-row">
                  <div>
                    <strong>{w.name}</strong>
                    <p className="small muted">
                      Watching: {w.target} ({w.interval})
                    </p>
                    <p className="small">{w.action}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleDelete("watcher", w.id)}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            className="subsection stack"
            onSubmit={(e) => void handleAddWatcher(e)}
          >
            <h3>Add Watcher</h3>
            <label className="field">
              <span>Name</span>
              <input
                type="text"
                value={watcherName}
                onChange={(e) => setWatcherName(e.target.value)}
                placeholder="Price Drop Check"
              />
            </label>
            <label className="field">
              <span>What to watch</span>
              <input
                type="text"
                value={watcherTarget}
                onChange={(e) => setWatcherTarget(e.target.value)}
                placeholder="Website URL, inbox, or folder"
              />
            </label>
            <label className="field">
              <span>How often to check</span>
              <input
                type="text"
                value={watcherInterval}
                onChange={(e) => setWatcherInterval(e.target.value)}
                placeholder="Every 30 minutes"
              />
            </label>
            <label className="field">
              <span>What to do when it changes</span>
              <textarea
                rows={2}
                value={watcherAction}
                onChange={(e) => setWatcherAction(e.target.value)}
                placeholder="Notify me in Chat and WhatsApp with a short summary."
              />
            </label>
            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingWatcher}
              >
                {savingWatcher ? "Adding..." : "Add Watcher"}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
