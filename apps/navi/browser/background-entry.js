import { sanitizeUrl } from "../../../packages/navi/browser/content/collector.ts";
let attached = null, attachedOrigin = null, port = null, connected = false, lastSnapshot = 0;
let lastSend = 0, attachmentEpoch = 0, pendingLink = null, replyTimer = null;
let grantChanges = Promise.resolve(), pendingTab = null;
const HOLD_MS = 1100;
const REPLY_TIMEOUT_MS = 5000; // Native browser RPC times out after four seconds.
const host = 'dev.navi.station';

const grantFor = url => url.protocol + '//' + url.hostname + '/*';
function clearReply(link) {
  if (pendingLink !== link) return;
  clearTimeout(replyTimer);
  replyTimer = null;
  pendingLink = null;
}
function revokeOrigin(origin) {
  // Finish any removal before a later popup attachment checks its grant.
  if (origin) grantChanges = grantChanges.then(() => browser.permissions.remove({origins: [origin]})).catch(() => {});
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
  // Port.disconnect() is not a promise of an onDisconnect event on this end.
  if (close) try { link.disconnect(); } catch {}
  setTimeout(connect, 2000);
}

function connect() {
  if (port) return;
  let link;
  try {
    link = browser.runtime.connectNative(host);
    port = link;
    link.onDisconnect.addListener(() => retireLink(link));
    link.onMessage.addListener(async reply => {
      if (link !== port || pendingLink !== link) return;
      clearReply(link);
      connected = reply?.ok === true;
      const item = connected && reply.result;
      if (item) {
        let result;
        const remaining = item.expires - Date.now();
        if (!Number.isFinite(item.expires) || remaining <= 0) {
          result = {ok:false, error:'Action expired before delivery'};
        } else {
          try {
            result = await within(execute(item.action, link, item.expires), Math.min(5000, remaining),
              'Browser action result unknown; the action was not retried');
          } catch (error) {
            result = {ok:false, error:error instanceof Error ? error.message : 'Browser action failed'};
          }
        }
        if (link === port) synchronize(link, {...result, ticket:item.ticket});
      } else {
        // A station with long polling wakes on a ready ticket. An older
        // station returns immediately, so preserve its former idle budget.
        const delay = !connected ? 1000 : Math.max(0, 350 - (performance.now() - lastSend));
        setTimeout(() => synchronize(link), delay);
      }
    });
    synchronize(link);
  } catch {
    if (link && link === port) retireLink(link, true);
    else setTimeout(connect, 2000);
  }
}

async function within(promise, ms, reason) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_,reject) => {timer = setTimeout(() => reject(new Error(reason)), ms);})
    ]);
  } finally { clearTimeout(timer); }
}
async function snapshot(tabId, epoch) {
  const tabs = (await browser.tabs.query({})).slice(0,40).map(tab => ({
    id:tab.id, title:(tab.title || '').slice(0,120), url:sanitizeUrl(tab.url || ''), active:tab.active
  }));
  if (tabId === null || epoch !== attachmentEpoch) return {tabs, page:{}};
  // This promise has no authority to change attachment state. A late reply
  // (the timeout doesn't cancel the browser API) must stay a late reply.
  try { return {tabs, page:await browser.tabs.sendMessage(tabId,{type:'observe'})}; }
  catch { return {tabs, page:{}, lost:true}; }
}
async function synchronize(link, result) {
  if (link !== port || pendingLink !== null) return;
  const params = {wait_ms:HOLD_MS};
  if (result) params.result = result;
  const epoch = attachmentEpoch;
  if (Date.now() - lastSnapshot > 1200 || result) {
    try {
      const shot = await within(snapshot(attached, epoch), 650, 'Observation timed out');
      if (link !== port) return;
      if (shot.lost && epoch === attachmentEpoch) revoke();
      const current = epoch === attachmentEpoch;
      params.snapshot = current ? {tabs:shot.tabs,attached,...shot.page} : {tabs:shot.tabs,attached:null};
      lastSnapshot = current ? Date.now() : 0;
    } catch { if (link === port && epoch === attachmentEpoch) lastSnapshot = 0; }
  }
  if (link !== port || pendingLink !== null) return;
  pendingLink = link;
  try {
    lastSend = performance.now();
    replyTimer = setTimeout(() => retireLink(link, true), REPLY_TIMEOUT_MS);
    link.postMessage({op:'browser_sync', params});
  } catch { retireLink(link, true); }
}

async function execute(action, link, expiry) {
  const epoch = attachmentEpoch;
  const check = () => {
    if (link !== port || Date.now() >= expiry) throw new Error('Browser action is no longer current');
    if (epoch !== attachmentEpoch) throw new Error('Attachment changed; action was not retried');
  };
  check();
  if (action.type === 'popup') {
    await browser.action.openPopup();
    return {ok:true,message:'Navi browser popup opened'};
  }
  if (action.type === 'attach') {
    // Native requests may reuse but never mint a popup grant.
    if (attached === null || attached !== action.tab) throw new Error('Open Navi in the selected tab and choose Attach first');
    return {ok:true,message:'The named tab is already attached'};
  }
  if (action.type === 'tab') {
    const tab = await browser.tabs.get(action.tab); check();
    await browser.tabs.update(tab.id,{active:true}); check();
    await browser.windows.update(tab.windowId,{focused:true});
    return {ok:true,message:'Browser tab selected'};
  }
  const id = attached;
  if (action.type !== 'click' || id === null || id !== action.tab) throw new Error('This tab is not attached for this action');
  const tab = await browser.tabs.get(id); check();
  // Never focus another tab as a side effect of a click. The content agent
  // validates action expiry, document identity, current target and focus.
  if (!tab.active || id !== attached) throw new Error('The attached page is no longer active');
  return browser.tabs.sendMessage(id,{...action, expires:expiry});
}
browser.tabs.onRemoved.addListener(id => {if(id===attached||id===pendingTab)revoke();});
browser.tabs.onUpdated.addListener((id,changes) => {if((id===attached||id===pendingTab)&&(changes.status==='loading'||changes.url))revoke();});
browser.runtime.onMessage.addListener(async (message,sender) => {
  if (!message || sender.tab || sender.id!==browser.runtime.id || sender.url!==browser.runtime.getURL('popup.html')) return undefined;
  if (message.type==='status') return {connected,attached};
  if (message.type==='detach') { await revoke(); return {connected,attached}; }
  if (message.type==='attach') {
    if (!Number.isInteger(message.tabId) || typeof message.url!=='string') throw new Error('Select a regular web page first');
    const url = new URL(message.url);
    if (url.protocol!=='http:' && url.protocol!=='https:') throw new Error('Select a regular web page first');
    const origin = grantFor(url);
    const previous = attachedOrigin;
    const link = port;
    const epoch = ++attachmentEpoch;
    // Invalidate the old native target before any asynchronous work and
    // remember this pending target so navigation/detach revokes the same grant.
    attached = null;
    pendingTab = message.tabId;
    attachedOrigin = origin;
    lastSnapshot = 0;
    if (previous && previous !== origin) revokeOrigin(previous);
    try {
      if (!link || !connected) throw new Error('Connect Navi Station first');
      await grantChanges;
      const stillCurrent = () => link === port && attachmentEpoch === epoch;
      if (!stillCurrent() || !await browser.permissions.contains({origins:[origin]})) throw new Error('Grant expired; attach again');
      const tab = await browser.tabs.get(message.tabId);
      if (!stillCurrent() || !tab.active || tab.url !== message.url || tab.status === 'loading') throw new Error('The tab changed; attach again');
      await browser.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
      const current = await browser.tabs.get(tab.id);
      if (!stillCurrent() || current.url !== tab.url || !current.active || current.status === 'loading') throw new Error('The tab changed; attach again');
      attached = tab.id;
      pendingTab = null;
      return {connected,attached};
    } catch (error) {
      if (attachmentEpoch === epoch) await revoke();
      throw error;
    }
  }
  return undefined;
});
connect();
