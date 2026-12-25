import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { MemoryItem, VaultEntry } from "../api/types";

export function MemoryVaultScreen() {
  // Learned Memories
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loadingMemories, setLoadingMemories] = useState(true);
  const [newMemoryText, setNewMemoryText] = useState("");
  const [newMemoryCategory, setNewMemoryCategory] = useState("");
  const [savingMemory, setSavingMemory] = useState(false);

  // Saved Passwords (never displays plaintext password)
  const [vaultItems, setVaultItems] = useState<VaultEntry[]>([]);
  const [loadingVault, setLoadingVault] = useState(true);
  const [domain, setDomain] = useState("");
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [savingVault, setSavingVault] = useState(false);

  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function loadMemories(q = searchQuery) {
    setLoadingMemories(true);
    setError("");
    try {
      const res = await api.getMemories(q);
      setMemories(res.items ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load learned memories.",
      );
    } finally {
      setLoadingMemories(false);
    }
  }

  async function loadVault() {
    setLoadingVault(true);
    setError("");
    try {
      const res = await api.getVault();
      setVaultItems(res.items ?? []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load saved passwords.",
      );
    } finally {
      setLoadingVault(false);
    }
  }

  useEffect(() => {
    void loadMemories("");
    void loadVault();
  }, []);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    await loadMemories(searchQuery);
  }

  async function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!newMemoryText.trim()) {
      setError("Write something for Navi to remember first.");
      return;
    }
    setSavingMemory(true);
    setError("");
    setNotice("");
    try {
      await api.addMemory({
        content: newMemoryText.trim(),
        category: newMemoryCategory.trim() || undefined,
      });
      setNewMemoryText("");
      setNewMemoryCategory("");
      setNotice("Saved to Navi's memory.");
      await loadMemories(searchQuery);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save memory.");
    } finally {
      setSavingMemory(false);
    }
  }

  async function handleForgetMemory(id: string) {
    setError("");
    setNotice("");
    try {
      await api.deleteMemory(id);
      setNotice("Memory forgotten.");
      await loadMemories(searchQuery);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not forget memory.");
    }
  }

  async function handleAddVault(e: React.FormEvent) {
    e.preventDefault();
    if (!domain.trim() || !username.trim() || !password) {
      setError("Enter website domain, username, and password.");
      return;
    }
    setSavingVault(true);
    setError("");
    setNotice("");
    try {
      await api.addVaultEntry({
        domain: domain.trim(),
        label: label.trim() || domain.trim(),
        username: username.trim(),
        password,
      });
      setDomain("");
      setLabel("");
      setUsername("");
      setPassword("");
      setNotice("Password stored securely in your local vault.");
      await loadVault();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save password.",
      );
    } finally {
      setSavingVault(false);
    }
  }

  async function handleDeleteVault(id: string) {
    setError("");
    setNotice("");
    try {
      await api.deleteVaultEntry(id);
      setNotice("Saved login removed.");
      await loadVault();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not remove saved login.",
      );
    }
  }

  return (
    <div className="stack">
      <header>
        <h1>Memory & Vault</h1>
        <p className="muted">
          Review what Navi remembers about your preferences and manage saved
          logins. Passwords are never shown in plain text.
        </p>
      </header>

      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}

      <div className="two-col">
        <section className="card stack">
          <h2>Learned Memories</h2>

          <form className="inline-form" onSubmit={(e) => void handleSearch(e)}>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search memories..."
              aria-label="Search learned memories"
            />
            <button type="submit" className="btn">
              Search
            </button>
            {searchQuery && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSearchQuery("");
                  void loadMemories("");
                }}
              >
                Clear
              </button>
            )}
          </form>

          {loadingMemories ? (
            <p className="muted">Loading memories...</p>
          ) : memories.length === 0 ? (
            <p className="muted small">No learned memories found.</p>
          ) : (
            <div className="stack">
              {memories.map((item) => (
                <div key={item.id} className="list-row">
                  <div>
                    <p>{item.content}</p>
                    <p className="small muted">
                      {item.category ? `${item.category}` : "General"}
                      {item.created_at ? ` • ${item.created_at}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleForgetMemory(item.id)}
                  >
                    Forget
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            className="subsection stack"
            onSubmit={(e) => void handleAddMemory(e)}
          >
            <h3>Add a Memory</h3>
            <label className="field">
              <span>What should Navi remember?</span>
              <textarea
                rows={2}
                value={newMemoryText}
                onChange={(e) => setNewMemoryText(e.target.value)}
                placeholder="e.g. I prefer concise bullet points and morning reminders at 8:30 AM."
              />
            </label>
            <label className="field">
              <span>Category (optional)</span>
              <input
                type="text"
                value={newMemoryCategory}
                onChange={(e) => setNewMemoryCategory(e.target.value)}
                placeholder="Preferences, Work, Family..."
              />
            </label>
            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingMemory}
              >
                {savingMemory ? "Saving..." : "Remember This"}
              </button>
            </div>
          </form>
        </section>

        <section className="card stack">
          <h2>Saved Passwords</h2>
          <p className="small muted">
            Stored encrypted on your device. Only the website, label, and
            username are displayed here.
          </p>

          {loadingVault ? (
            <p className="muted">Loading saved logins...</p>
          ) : vaultItems.length === 0 ? (
            <p className="muted small">No saved passwords yet.</p>
          ) : (
            <div className="stack">
              {vaultItems.map((entry) => (
                <div key={entry.id} className="list-row">
                  <div>
                    <strong>{entry.label}</strong>
                    <p className="small muted">
                      {entry.domain} • {entry.username}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleDeleteVault(entry.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            className="subsection stack"
            onSubmit={(e) => void handleAddVault(e)}
          >
            <h3>Save a Password</h3>
            <label className="field">
              <span>Website Domain</span>
              <input
                type="text"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="example.com"
              />
            </label>
            <label className="field">
              <span>Label</span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Personal Account"
              />
            </label>
            <label className="field">
              <span>Username or Email</span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="you@example.com"
                autoComplete="off"
              />
            </label>
            <label className="field">
              <span>Password (stored encrypted, never shown again)</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                autoComplete="new-password"
              />
            </label>
            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingVault}
              >
                {savingVault ? "Saving..." : "Save to Vault"}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
