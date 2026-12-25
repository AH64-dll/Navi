"use strict";
(() => {
  // ../../packages/navi/src/protocol/limits.ts
  var MAX_ENVELOPE_BYTES = 64 * 1024;
  var MAX_OBSERVATION_BYTES = 16 * 1024;
  var MAX_QUEUE_BYTES = 2 * MAX_ENVELOPE_BYTES;
  var MAX_URL_CHARS = 512;
  var MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;

  // ../../packages/navi/browser/content/collector.ts
  var FORBIDDEN_TEXT_CHARACTERS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
  var textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
  function sanitizeUrl(raw) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return "";
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return "";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    const path = parsed.pathname.length > 0 ? parsed.pathname : "/";
    const sanitized = stripForbiddenCharacters(`${parsed.origin}${path}`);
    return sanitized.length > MAX_URL_CHARS ? sanitized.slice(0, MAX_URL_CHARS) : sanitized;
  }
  function stripForbiddenCharacters(value) {
    return value.replace(FORBIDDEN_TEXT_CHARACTERS, "");
  }

  // browser/background-entry.js
  var attached = null;
  var attachedOrigin = null;
  var port = null;
  var connected = false;
  var lastSnapshot = 0;
  var lastSend = 0;
  var attachmentEpoch = 0;
  var pendingLink = null;
  var replyTimer = null;
  var grantChanges = Promise.resolve();
  var pendingTab = null;
  var HOLD_MS = 1100;
  var REPLY_TIMEOUT_MS = 5e3;
  var host = "dev.navi.station";
  var grantFor = (url) => url.protocol + "//" + url.hostname + "/*";
  function clearReply(link) {
    if (pendingLink !== link) return;
    clearTimeout(replyTimer);
    replyTimer = null;
    pendingLink = null;
  }
  function revokeOrigin(origin) {
    if (origin) grantChanges = grantChanges.then(() => browser.permissions.remove({ origins: [origin] })).catch(() => {
    });
    return grantChanges;
  }
  function revoke() {
    attachmentEpoch++;
    attached = null;
    pendingTab = null;
    lastSnapshot = 0;
    const origin = attachedOrigin;
    attachedOrigin = null;
    return revokeOrigin(origin);
  }
  function retireLink(link, close = false) {
    if (link !== port) return;
    clearReply(link);
    port = null;
    connected = false;
    revoke();
    if (close) try {
      link.disconnect();
    } catch {
    }
    setTimeout(connect, 2e3);
  }
  function connect() {
    if (port) return;
    let link;
    try {
      link = browser.runtime.connectNative(host);
      port = link;
      link.onDisconnect.addListener(() => retireLink(link));
      link.onMessage.addListener(async (reply) => {
        if (link !== port || pendingLink !== link) return;
        clearReply(link);
        connected = reply?.ok === true;
        const item = connected && reply.result;
        if (item) {
          let result;
          const remaining = item.expires - Date.now();
          if (!Number.isFinite(item.expires) || remaining <= 0) {
            result = { ok: false, error: "Action expired before delivery" };
          } else {
            try {
              result = await within(
                execute(item.action, link, item.expires),
                Math.min(5e3, remaining),
                "Browser action result unknown; the action was not retried"
              );
            } catch (error) {
              result = { ok: false, error: error instanceof Error ? error.message : "Browser action failed" };
            }
          }
          if (link === port) synchronize(link, { ...result, ticket: item.ticket });
        } else {
          const delay = !connected ? 1e3 : Math.max(0, 350 - (performance.now() - lastSend));
          setTimeout(() => synchronize(link), delay);
        }
      });
      synchronize(link);
    } catch {
      if (link && link === port) retireLink(link, true);
      else setTimeout(connect, 2e3);
    }
  }
  async function within(promise, ms, reason) {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(reason)), ms);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function snapshot(tabId, epoch) {
    const tabs = (await browser.tabs.query({})).slice(0, 40).map((tab) => ({
      id: tab.id,
      title: (tab.title || "").slice(0, 120),
      url: sanitizeUrl(tab.url || ""),
      active: tab.active
    }));
    if (tabId === null || epoch !== attachmentEpoch) return { tabs, page: {} };
    try {
      return { tabs, page: await browser.tabs.sendMessage(tabId, { type: "observe" }) };
    } catch {
      return { tabs, page: {}, lost: true };
    }
  }
  async function synchronize(link, result) {
    if (link !== port || pendingLink !== null) return;
    const params = { wait_ms: HOLD_MS };
    if (result) params.result = result;
    const epoch = attachmentEpoch;
    if (Date.now() - lastSnapshot > 1200 || result) {
      try {
        const shot = await within(snapshot(attached, epoch), 650, "Observation timed out");
        if (link !== port) return;
        if (shot.lost && epoch === attachmentEpoch) revoke();
        const current = epoch === attachmentEpoch;
        params.snapshot = current ? { tabs: shot.tabs, attached, ...shot.page } : { tabs: shot.tabs, attached: null };
        lastSnapshot = current ? Date.now() : 0;
      } catch {
        if (link === port && epoch === attachmentEpoch) lastSnapshot = 0;
      }
    }
    if (link !== port || pendingLink !== null) return;
    pendingLink = link;
    try {
      lastSend = performance.now();
      replyTimer = setTimeout(() => retireLink(link, true), REPLY_TIMEOUT_MS);
      link.postMessage({ op: "browser_sync", params });
    } catch {
      retireLink(link, true);
    }
  }
  async function execute(action, link, expiry) {
    const epoch = attachmentEpoch;
    const check = () => {
      if (link !== port || Date.now() >= expiry) throw new Error("Browser action is no longer current");
      if (epoch !== attachmentEpoch) throw new Error("Attachment changed; action was not retried");
    };
    check();
    if (action.type === "popup") {
      await browser.action.openPopup();
      return { ok: true, message: "Navi browser popup opened" };
    }
    if (action.type === "attach") {
      if (attached === null || attached !== action.tab) throw new Error("Open Navi in the selected tab and choose Attach first");
      return { ok: true, message: "The named tab is already attached" };
    }
    if (action.type === "tab") {
      const tab2 = await browser.tabs.get(action.tab);
      check();
      await browser.tabs.update(tab2.id, { active: true });
      check();
      await browser.windows.update(tab2.windowId, { focused: true });
      return { ok: true, message: "Browser tab selected" };
    }
    const id = attached;
    if (action.type !== "click" || id === null || id !== action.tab) throw new Error("This tab is not attached for this action");
    const tab = await browser.tabs.get(id);
    check();
    if (!tab.active || id !== attached) throw new Error("The attached page is no longer active");
    return browser.tabs.sendMessage(id, { ...action, expires: expiry });
  }
  browser.tabs.onRemoved.addListener((id) => {
    if (id === attached || id === pendingTab) revoke();
  });
  browser.tabs.onUpdated.addListener((id, changes) => {
    if ((id === attached || id === pendingTab) && (changes.status === "loading" || changes.url)) revoke();
  });
  browser.runtime.onMessage.addListener(async (message, sender) => {
    if (!message || sender.tab || sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL("popup.html")) return void 0;
    if (message.type === "status") return { connected, attached };
    if (message.type === "detach") {
      await revoke();
      return { connected, attached };
    }
    if (message.type === "attach") {
      if (!Number.isInteger(message.tabId) || typeof message.url !== "string") throw new Error("Select a regular web page first");
      const url = new URL(message.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Select a regular web page first");
      const origin = grantFor(url);
      const previous = attachedOrigin;
      const link = port;
      const epoch = ++attachmentEpoch;
      attached = null;
      pendingTab = message.tabId;
      attachedOrigin = origin;
      lastSnapshot = 0;
      if (previous && previous !== origin) revokeOrigin(previous);
      try {
        if (!link || !connected) throw new Error("Connect Navi Station first");
        await grantChanges;
        const stillCurrent = () => link === port && attachmentEpoch === epoch;
        if (!stillCurrent() || !await browser.permissions.contains({ origins: [origin] })) throw new Error("Grant expired; attach again");
        const tab = await browser.tabs.get(message.tabId);
        if (!stillCurrent() || !tab.active || tab.url !== message.url || tab.status === "loading") throw new Error("The tab changed; attach again");
        await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
        const current = await browser.tabs.get(tab.id);
        if (!stillCurrent() || current.url !== tab.url || !current.active || current.status === "loading") throw new Error("The tab changed; attach again");
        attached = tab.id;
        pendingTab = null;
        return { connected, attached };
      } catch (error) {
        if (attachmentEpoch === epoch) await revoke();
        throw error;
      }
    }
    return void 0;
  });
  connect();
})();
