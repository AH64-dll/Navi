import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ChannelStatus, WhatsAppAccessPolicy } from "../api/types";
import { QrDisplay } from "./QrDisplay";

interface WhatsAppSetupCardProps {
  status: ChannelStatus;
  onUpdated: () => void;
}

const COUNTRY_CODES = [
  { code: "+1", label: "US / Canada (+1)" },
  { code: "+44", label: "United Kingdom (+44)" },
  { code: "+20", label: "Egypt (+20)" },
  { code: "+91", label: "India (+91)" },
  { code: "+49", label: "Germany (+49)" },
  { code: "+33", label: "France (+33)" },
  { code: "+34", label: "Spain (+34)" },
  { code: "+39", label: "Italy (+39)" },
  { code: "+61", label: "Australia (+61)" },
  { code: "+81", label: "Japan (+81)" },
  { code: "+55", label: "Brazil (+55)" },
  { code: "+52", label: "Mexico (+52)" },
  { code: "+971", label: "UAE (+971)" },
  { code: "+966", label: "Saudi Arabia (+966)" },
];

export function WhatsAppSetupCard({
  status,
  onUpdated,
}: WhatsAppSetupCardProps) {
  const [tab, setTab] = useState<"qr" | "phone">("qr");

  // QR flow
  const [qrSvg, setQrSvg] = useState("");
  const [qrCountdown, setQrCountdown] = useState(0);
  const [qrLoading, setQrLoading] = useState(false);

  // Phone code flow
  const [countryCode, setCountryCode] = useState("+1");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [codeLoading, setCodeLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Access policy
  const [policy, setPolicy] = useState<WhatsAppAccessPolicy>(
    status.access_policy ?? "just_me",
  );
  const [selectedContactsText, setSelectedContactsText] = useState(
    (status.allowed_contacts ?? []).join(", "),
  );
  const [savingAccess, setSavingAccess] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [pairingActive, setPairingActive] = useState(false);
  const [senderBusyId, setSenderBusyId] = useState<string | null>(null);

  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (status.access_policy) {
      setPolicy(status.access_policy);
    }
    if (status.allowed_contacts) {
      setSelectedContactsText(status.allowed_contacts.join(", "));
    }
  }, [status.access_policy, status.allowed_contacts]);

  useEffect(() => {
    if (qrCountdown <= 0) return;
    const timer = window.setInterval(() => {
      setQrCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [qrCountdown]);

  useEffect(() => {
    if (!pairingActive || status.connected) return;
    const poll = window.setInterval(() => {
      void (async () => {
        try {
          const st = await api.getWhatsAppStatus();
          if (st.qr_svg) {
            setQrSvg(st.qr_svg);
            if (typeof st.expires_in_seconds === "number") {
              setQrCountdown(st.expires_in_seconds);
            }
          }
          if (st.pairing_code) {
            setPairingCode(st.pairing_code);
          }
          if (st.last_error) {
            setError(st.last_error);
          }
          if (st.connected) {
            setPairingActive(false);
            setQrSvg("");
            setPairingCode("");
            setNotice("WhatsApp is now connected!");
            onUpdated();
          }
        } catch {
          // Keep polling quietly on transient hiccups
        }
      })();
    }, 2000);
    return () => window.clearInterval(poll);
  }, [pairingActive, status.connected, onUpdated]);

  async function handleStartQr() {
    setQrLoading(true);
    setError("");
    setNotice("");
    try {
      const res = await api.startWhatsAppQr();
      setQrSvg(res.qr_svg);
      setQrCountdown(res.expires_in_seconds ?? 60);
      if (res.connected) {
        setPairingActive(false);
        setNotice("WhatsApp is already connected.");
        onUpdated();
      } else {
        setPairingActive(true);
        if (res.message) setNotice(res.message);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not start WhatsApp QR pairing.",
      );
    } finally {
      setQrLoading(false);
    }
  }

  async function handleStartPhoneCode(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = phoneNumber.replace(/[^\d]/g, "");
    if (!cleaned) {
      setError("Enter your WhatsApp phone number.");
      return;
    }
    setCodeLoading(true);
    setError("");
    setNotice("");
    setCopiedCode(false);
    try {
      const res = await api.startWhatsAppCode({
        country_code: countryCode,
        phone_number: cleaned,
      });
      setPairingCode(res.pairing_code);
      setPairingActive(true);
      if (res.message) setNotice(res.message);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not generate pairing code.",
      );
    } finally {
      setCodeLoading(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setError("");
    setNotice("");
    try {
      await api.disconnectWhatsApp();
      setPairingActive(false);
      setQrSvg("");
      setPairingCode("");
      setNotice("WhatsApp disconnected.");
      onUpdated();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not disconnect WhatsApp.",
      );
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleCopyCode() {
    if (!pairingCode) return;
    try {
      await navigator.clipboard.writeText(pairingCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setError("Could not copy automatically. Select the code and copy it.");
    }
  }

  async function handleSaveAccess(nextPolicy: WhatsAppAccessPolicy) {
    setPolicy(nextPolicy);
    setSavingAccess(true);
    setError("");
    setNotice("");
    try {
      const contacts = selectedContactsText
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      await api.updateWhatsAppAccess({
        policy: nextPolicy,
        allowed_contacts:
          nextPolicy === "selected_contacts" ? contacts : undefined,
      });
      setNotice("Saved who can talk to Navi on WhatsApp.");
      onUpdated();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update access rules.",
      );
    } finally {
      setSavingAccess(false);
    }
  }

  async function handleSenderDecision(
    senderId: string,
    decision: "approve" | "ignore",
  ) {
    setSenderBusyId(senderId);
    setError("");
    try {
      await api.approveWhatsAppSender({ sender_id: senderId, decision });
      setNotice(
        decision === "approve"
          ? "Contact approved to message Navi."
          : "Request ignored.",
      );
      onUpdated();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update sender request.",
      );
    } finally {
      setSenderBusyId(null);
    }
  }

  const pendingSenders = status.pending_senders ?? [];

  return (
    <article className="card stack">
      <div className="row-between">
        <div>
          <h3>WhatsApp</h3>
          <p className="muted small">Connect in about 15 seconds.</p>
        </div>
        <div className="button-row">
          <span
            className={`badge ${status.connected ? "badge-green" : "badge-muted"}`}
          >
            {status.connected
              ? `Connected${status.account_name ? ` (${status.account_name})` : ""}`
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

      <div className="tab-row" role="tablist" aria-label="WhatsApp linking method">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "qr"}
          className={`tab-btn ${tab === "qr" ? "tab-btn-active" : ""}`}
          onClick={() => setTab("qr")}
        >
          Scan QR Code
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "phone"}
          className={`tab-btn ${tab === "phone" ? "tab-btn-active" : ""}`}
          onClick={() => setTab("phone")}
        >
          Link with Phone Number
        </button>
      </div>

      {tab === "qr" ? (
        <div className="stack">
          <p className="small muted">
            Open WhatsApp on your phone, tap <strong>Linked Devices</strong>,
            then scan the code below.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={qrLoading}
              onClick={() => void handleStartQr()}
            >
              {qrLoading
                ? "Preparing QR..."
                : qrSvg
                  ? "Refresh QR Code"
                  : "Show QR Code"}
            </button>
            {qrSvg && (
              <button type="button" className="btn" onClick={onUpdated}>
                Check Connection
              </button>
            )}
          </div>

          {qrSvg && (
            <div className="stack center-box">
              <QrDisplay svg={qrSvg} alt="WhatsApp login QR code" />
              <p className="small muted">
                {qrCountdown > 0
                  ? `Code refreshes in ${qrCountdown}s`
                  : "QR code expired — click Refresh QR Code to get a new one."}
              </p>
            </div>
          )}
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => void handleStartPhoneCode(e)}
        >
          <p className="small muted">
            Enter your phone number to get an 8-character code you can type into
            WhatsApp on your phone.
          </p>
          <div className="form-row">
            <label className="field field-compact">
              <span>Country</span>
              <select
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Phone Number</span>
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="555 123 4567"
              />
            </label>
          </div>
          <div className="button-row">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={codeLoading}
            >
              {codeLoading ? "Getting Code..." : "Get 8-Character Code"}
            </button>
          </div>

          {pairingCode && (
            <div className="code-banner">
              <span className="pairing-code">{pairingCode}</span>
              <button
                type="button"
                className="btn"
                onClick={() => void handleCopyCode()}
              >
                {copiedCode ? "Copied" : "Copy Code"}
              </button>
              <p className="small muted">
                On your phone: WhatsApp &rarr; Linked Devices &rarr; Link a
                Device &rarr; Link with phone number instead.
              </p>
            </div>
          )}
        </form>
      )}

      <fieldset className="fieldset stack">
        <legend>Who can talk to Navi?</legend>

        <label className="radio-card">
          <input
            type="radio"
            name="wa-access-policy"
            checked={policy === "just_me"}
            disabled={savingAccess}
            onChange={() => void handleSaveAccess("just_me")}
          />
          <div>
            <strong>Just Me (Recommended)</strong>
            <p className="small muted">
              Only messages from your own WhatsApp account reach Navi.
            </p>
          </div>
        </label>

        <label className="radio-card">
          <input
            type="radio"
            name="wa-access-policy"
            checked={policy === "selected_contacts"}
            disabled={savingAccess}
            onChange={() => setPolicy("selected_contacts")}
          />
          <div>
            <strong>Me + Selected Contacts</strong>
            <p className="small muted">
              You plus specific friends or family phone numbers you list below.
            </p>
          </div>
        </label>

        {policy === "selected_contacts" && (
          <div className="inset-box stack">
            <label className="field">
              <span>Allowed Phone Numbers (comma-separated)</span>
              <input
                type="text"
                value={selectedContactsText}
                onChange={(e) => setSelectedContactsText(e.target.value)}
                placeholder="+15551234567, +447700900123"
              />
            </label>
            <div>
              <button
                type="button"
                className="btn"
                disabled={savingAccess}
                onClick={() => void handleSaveAccess("selected_contacts")}
              >
                {savingAccess ? "Saving..." : "Save Allowed Contacts"}
              </button>
            </div>
          </div>
        )}

        <label className="radio-card">
          <input
            type="radio"
            name="wa-access-policy"
            checked={policy === "approve_unknown"}
            disabled={savingAccess}
            onChange={() => void handleSaveAccess("approve_unknown")}
          />
          <div>
            <strong>Approve Unknown Senders</strong>
            <p className="small muted">
              New people wait for your approval before Navi replies to them.
            </p>
          </div>
        </label>
      </fieldset>

      {pendingSenders.length > 0 && (
        <div className="subsection stack">
          <h4>Waiting for Approval</h4>
          {pendingSenders.map((sender) => (
            <div key={sender.id} className="list-row">
              <div>
                <strong>{sender.display_name}</strong>
                {sender.phone_preview ? ` (${sender.phone_preview})` : ""}
                {sender.last_message_preview && (
                  <p className="small muted">"{sender.last_message_preview}"</p>
                )}
              </div>
              <div className="button-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={senderBusyId === sender.id}
                  onClick={() => void handleSenderDecision(sender.id, "approve")}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={senderBusyId === sender.id}
                  onClick={() => void handleSenderDecision(sender.id, "ignore")}
                >
                  Ignore
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {notice && <p className="notice notice-ok">{notice}</p>}
      {error && <p className="notice notice-err">{error}</p>}
    </article>
  );
}
