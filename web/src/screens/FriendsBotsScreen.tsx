import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { PeerItem, PeerTrustLevel, SubBotItem } from "../api/types";

import { relayOrigin, type FriendDraft } from "../friends";
const TRUST_OPTIONS: Array<{ value: PeerTrustLevel; label: string }> = [
  { value: "ask", label: "Manual replies" },
  { value: "limited", label: "AI text replies" },
];

export function FriendsBotsScreen({draft}: {draft: FriendDraft}) {
  const [online, setOnline] = useState(true);
  const [modelReady, setModelReady] = useState<boolean>();
  const [invited, setInvited] = useState("");
  const [auto, setAuto] = useState(false);
  const handled = useRef(false);
  const revision = useRef(0);
  const [peers, setPeers] = useState<PeerItem[]>([]);
  const [subBots, setSubBots] = useState<SubBotItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // Invite creation
  const [inviteLabel, setInviteLabel] = useState(draft.invite ? draft.name ?? "" : "");
  const [generatedInvite, setGeneratedInvite] = useState("");
  const [inviteExpiry, setInviteExpiry] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Accept invite
  const [pasteCode, setPasteCode] = useState(draft.code ?? "");
  const [friendNickname, setFriendNickname] = useState("");
  const [accepting, setAccepting] = useState(false);

  // Quick message to online peer
  const [peerDrafts, setPeerDrafts] = useState<Record<string, string>>({});
  const [sendingPeerId, setSendingPeerId] = useState<string | null>(null);

  // Sub-assistant form
  const [botName, setBotName] = useState("");
  const [botSpecialty, setBotSpecialty] = useState("");
  const [botInstructions, setBotInstructions] = useState("");
  const [botModel, setBotModel] = useState("");
  const [addingBot, setAddingBot] = useState(false);

  async function loadPeers(quiet = false) {
    const request = ++revision.current;
    if (!quiet) { setLoading(true); setError(""); }
    try {
      const res = await api.getPeers();
      if (request !== revision.current) return;
      setModelReady(res.text_model_available);
      setPeers(res.peers ?? []);
      if (draft.text && draft.name && !handled.current) {
        handled.current = true;
        const matches = res.peers.filter(p => p.name.toLowerCase() === draft.name!.toLowerCase());
        if (matches.length === 1) {
          const peer = matches[0];
          setPeerDrafts({ [peer.id]: draft.text });
          setNotice("Review your draft for " + peer.name + " and press Send when ready.");
          window.setTimeout(() => document.getElementById("draft-"+peer.id)?.focus(), 100);
        } else {
          setError("Choose a unique friend name. Nothing was sent.");
          setInviteLabel(draft.name);
        }
      }
      setSubBots(res.sub_bots ?? []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load friends and assistants.",
      );
    } finally {
      if (!quiet) setLoading(false);
    }
  }

  useEffect(() => {
    void loadPeers();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadPeers(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!generatedInvite || !inviteExpiry) return;
    if (peers.some(p => p.id === invited && p.status === "online")) {
      setGeneratedInvite("");
      setNotice("Your friend joined. You can send a message below.");
      return;
    }
    const timeout = window.setTimeout(() => setGeneratedInvite(""), Math.max(0, Date.parse(inviteExpiry)-Date.now()));
    return () => window.clearTimeout(timeout);
  }, [peers, invited, generatedInvite, inviteExpiry]);

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    setCreatingInvite(true);
    setError("");
    setNotice("");
    setCopiedInvite(false);
    try {
      setGeneratedInvite("");
      const res = await api.createPeerInvite(inviteLabel,online,auto);
      await loadPeers(true);
      setGeneratedInvite(res.invite_code);
      setInvited(res.peer_id);
      setInviteExpiry(res.expires_at ?? "");
      setInviteLabel("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not create a friend invite code.",
      );
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInvite() {
    if (!generatedInvite) return;
    try {
      await navigator.clipboard.writeText(generatedInvite);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setError("Could not copy automatically. Select and copy the code.");
    }
  }

  async function handleAcceptInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!pasteCode.trim()) {
      setError("Paste your friend's invite code first.");
      return;
    }
    setAccepting(true);
    setError("");
    setNotice("");
    try {
      await api.acceptPeerInvite({
        invite_code: pasteCode.trim(), auto_reply: auto,
        nickname: friendNickname.trim() || undefined,
      });
      setPasteCode("");
      setFriendNickname("");
      setNotice("Invitation accepted. Waiting for both bots to join.");
      await loadPeers();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not connect with that invite code.",
      );
    } finally {
      setAccepting(false);
    }
  }

  async function handleUpdateTrust(
    peer: PeerItem,
    trustLevel: PeerTrustLevel,
    paused?: boolean,
  ) {
    setError("");
    setNotice("");
    try {
      await api.updatePeerTrust(peer.id, {
        trust_level: trustLevel,
        paused: paused ?? peer.paused ?? false,
      });
      setNotice(`Updated permissions for ${peer.name}.`);
      await loadPeers();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not update friend permissions.",
      );
    }
  }

  async function handleSendPeerMessage(peer: PeerItem, e: React.FormEvent) {
    e.preventDefault();
    const text = (peerDrafts[peer.id] ?? "").trim();
    if (!text) return;
    setSendingPeerId(peer.id);
    setError("");
    setNotice("");
    try {
      await api.sendPeerMessage(peer.id, { message: text });
      await loadPeers(true);
      setPeerDrafts((prev) => ({ ...prev, [peer.id]: "" }));
      setNotice(`Sent message to ${peer.name}.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Could not message ${peer.name}.`,
      );
    } finally {
      setSendingPeerId(null);
    }
  }

  async function handleRevoke(peer: PeerItem) {
    setError("");
    setNotice("");
    try {
      if (!window.confirm("Disconnect " + peer.name + " and erase this local conversation?")) return;
      await api.revokePeer(peer.id);
      if (invited === peer.id) setGeneratedInvite("");
      setNotice(`Disconnected ${peer.name}.`);
      await loadPeers();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not revoke connection.",
      );
    }
  }

  async function handleAddSubBot(e: React.FormEvent) {
    e.preventDefault();
    if (!botName.trim() || !botSpecialty.trim() || !botInstructions.trim()) {
      setError("Fill out name, specialty, and instructions for your assistant.");
      return;
    }
    setAddingBot(true);
    setError("");
    setNotice("");
    try {
      await api.addSubBot({
        name: botName.trim(),
        specialty: botSpecialty.trim(),
        instructions: botInstructions.trim(),
        model: botModel.trim() || undefined,
      });
      setBotName("");
      setBotSpecialty("");
      setBotInstructions("");
      setBotModel("");
      setNotice("Specialist assistant added.");
      await loadPeers();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not add specialist assistant.",
      );
    } finally {
      setAddingBot(false);
    }
  }

  async function handleDeleteSubBot(bot: SubBotItem) {
    setError("");
    setNotice("");
    try {
      await api.deleteSubBot(bot.id);
      setNotice(`Removed specialist assistant ${bot.name}.`);
      await loadPeers();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not remove specialist assistant.",
      );
    }
  }

  return (
    <div className="stack">
      <header className="row-between">
        <div>
          <h1>Friends & Bots</h1>
          <p className="muted">
            Share a one-use code privately. Both apps must stay open for a temporary connection.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading}
          onClick={() => void loadPeers()}
        >
          Refresh
        </button>
      </header>

      <section className="notice">
        <label className="peer-toggle">
          <input type="checkbox" checked={auto} disabled={modelReady === false} onChange={e=>setAuto(e.target.checked)} />
          Let my AI reply to new friends
        </label>
        <p className="small muted">{modelReady === false
            ? "To enable automatic replies, choose an API model or Ollama in Connections. Manual chat is available now."
            : "Your text model receives recent messages from this friend when enabled. It has no access to your tools, personal memory or files. You can change this per friend."}</p>
      </section>
      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}

      <div className="two-col">
        <form
          className="card stack"
          onSubmit={(e) => void handleCreateInvite(e)}
        >
          <h2>Invite a friend</h2>
          <label className="field">
            <span>Connection</span>
            <select aria-label="Connection" value={online ? "online":"local"} onChange={e=>setOnline(e.target.value==="online")}>
              <option value="online">Online · temporary Cloudflare tunnel</option>
              <option value="local">Local · this computer only</option>
            </select>
          </label>
          <p className="small muted">{online
            ? "Creating a code opens a public relay through Cloudflare. It can see messages in transit. Share only non-sensitive text."
            : "For two separate profiles on this computer. No tunnel is started."}</p>
          <label className="field">
            <span>Friend’s name</span>
            <input
              type="text"
              value={inviteLabel}
              onChange={(e) => setInviteLabel(e.target.value)}
              placeholder="e.g. Alex"
            />
          </label>
          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={creatingInvite}
            >
              {creatingInvite ? "Creating..." : "Create Invite Code"}
            </button>
          </div>

          {generatedInvite && (
            <div className="inset-box stack">
              <strong className="small">Share this one-use code privately.</strong>
              <code className="wrap-code">{generatedInvite}</code>
              <div className="row-between">
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleCopyInvite()}
                >
                  {copiedInvite ? "Copied" : "Copy Invite Code"}
                </button>
                {inviteExpiry && (
                  <span className="small muted">Expires at {new Date(inviteExpiry).toLocaleTimeString()}</span>
                )}
              </div>
            </div>
          )}
        </form>

        <form
          className="card stack"
          onSubmit={(e) => void handleAcceptInvite(e)}
        >
          <h2>Join a friend</h2>
          <p className="small muted">
            Accept only a code from someone you trust. The relay operator can read the messages.
          </p>
          <label className="field">
            <span>Friend Invite Code</span>
            <textarea
              rows={3}
              value={pasteCode}
              onChange={(e) => setPasteCode(e.target.value)}
              placeholder="Paste your friend's invite code here"
            />
          </label>
          {pasteCode && <small className="wrap-code">{relayOrigin(pasteCode) || "Check the invitation code."}</small>}
          <label className="field">
            <span>Friend's Name (optional)</span>
            <input
              type="text"
              value={friendNickname}
              onChange={(e) => setFriendNickname(e.target.value)}
              placeholder="How you want their name shown"
            />
          </label>
          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={accepting}
            >
              {accepting ? "Connecting..." : "Connect Friend"}
            </button>
          </div>
        </form>
      </div>

      <section className="card stack">
        <h2>Connected Friends ({peers.length})</h2>
        {loading ? (
          <p className="muted">Loading...</p>
        ) : peers.length === 0 ? (
          <p className="muted small">No friends connected yet.</p>
        ) : (
          <div className="stack">
            {peers.map((peer) => {
              const isPaused = peer.paused || peer.status === "paused";
              return (
                <div key={peer.id} className="inset-box stack">
                  <div className="row-between">
                    <div>
                      <strong>{peer.name}</strong>{" "}
                      <span
                        className={`badge ${
                          isPaused
                            ? "badge-yellow"
                            : peer.status === "online"
                              ? "badge-green"
                              : peer.status === "connecting"
                                ? "badge-yellow"
                                : "badge-muted"
                        }`}
                      >
                        {isPaused ? "Paused" : peer.status === "pending" ? "Waiting for friend" : peer.status}
                      </span>
                      {peer.last_seen && (
                        <p className="small muted">Last active: {peer.last_seen}</p>
                      )}
                      {peer.last_error && !isPaused && peer.status !== "online" && (
                        <p className="small muted">{peer.last_error}</p>
                      )}
                    </div>

                    <div className="button-row">
                      <label className="sr-only" htmlFor={`trust-${peer.id}`}>
                        Trust level for {peer.name}
                      </label>
                      <select
                        id={`trust-${peer.id}`}
                        value={peer.trust_level}
                        onChange={(e) =>
                          void handleUpdateTrust(
                            peer,
                            e.target.value as PeerTrustLevel,
                          )
                        }
                      >
                        {TRUST_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} disabled={opt.value==="limited" && modelReady===false}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void handleUpdateTrust(
                            peer,
                            peer.trust_level,
                            !isPaused,
                          )
                        }
                      >
                        {isPaused ? "Resume" : "Pause"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => void handleRevoke(peer)}
                      >
                        Revoke
                      </button>
                    </div>
                  </div>
                  {!!peer.messages?.length && (
                    <div className="peer-log" aria-label={"Conversation with " + peer.name}>
                      {peer.messages.slice().reverse().map(m =>
                        <div key={m.id} className={"peer-line peer-"+m.role}>
                          <strong>{m.role==="peer" ? peer.name : m.role==="bot" ? "Navi" : "You"}</strong>
                          <span>{m.content}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {!isPaused && (
                    <form
                      className="inline-form"
                      onSubmit={(e) => void handleSendPeerMessage(peer, e)}
                    >
                      <input
                        type="text"
                        id={"draft-"+peer.id}
                        value={peerDrafts[peer.id] ?? ""}
                        onChange={(e) =>
                          setPeerDrafts((prev) => ({
                            ...prev,
                            [peer.id]: e.target.value,
                          }))
                        }
                        placeholder={`Message ${peer.name}’s bot`}
                      />
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={
                          peer.status !== "online" || sendingPeerId === peer.id ||
                          !(peerDrafts[peer.id] ?? "").trim()
                        }
                      >
                        {sendingPeerId === peer.id ? "Sending..." : "Send"}
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="card stack">
        <h2>Personal Specialist Sub-Assistants ({subBots.length})</h2>
        <p className="muted small">
          Create focused helpers for topics like travel planning, writing, or
          household budgets.
        </p>

        {subBots.length > 0 && (
          <div className="card-grid">
            {subBots.map((bot) => (
              <article key={bot.id} className="inset-box stack">
                <div className="row-between">
                  <strong>{bot.name}</strong>
                  <span className="badge badge-muted">{bot.specialty}</span>
                </div>
                <p className="small muted">{bot.instructions}</p>
                {bot.model && (
                  <p className="small muted">AI model: {bot.model}</p>
                )}
                <div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleDeleteSubBot(bot)}
                  >
                    Remove
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}

        <form
          className="subsection stack"
          onSubmit={(e) => void handleAddSubBot(e)}
        >
          <h3>Add Specialist Sub-Assistant</h3>
          <div className="form-row">
            <label className="field">
              <span>Assistant Name</span>
              <input
                type="text"
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                placeholder="e.g. Travel Planner"
              />
            </label>
            <label className="field">
              <span>Specialty</span>
              <input
                type="text"
                value={botSpecialty}
                onChange={(e) => setBotSpecialty(e.target.value)}
                placeholder="Flights, hotels, and itineraries"
              />
            </label>
          </div>
          <label className="field">
            <span>Instructions</span>
            <textarea
              rows={3}
              value={botInstructions}
              onChange={(e) => setBotInstructions(e.target.value)}
              placeholder="Prefer direct flights, check baggage rules, and summarize prices clearly."
            />
          </label>
          <label className="field">
            <span>Preferred AI Model (optional)</span>
            <input
              type="text"
              value={botModel}
              onChange={(e) => setBotModel(e.target.value)}
              placeholder="Leave blank to use your Primary AI"
            />
          </label>
          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={addingBot}
            >
              {addingBot ? "Adding..." : "Add Sub-Assistant"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
