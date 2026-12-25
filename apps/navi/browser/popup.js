const statusText = document.getElementById('status');
const attach = document.getElementById('attach');
const detach = document.getElementById('detach');
let target;
function show(status) {
  statusText.textContent = (status.connected?'Local station connected':'Local station disconnected')
    +(status.attached!==null?' · tab attached':'');
}
function report(error) { statusText.textContent = error.message || 'Browser permission request failed'; }
attach.disabled=true;
browser.tabs.query({active:true,currentWindow:true}).then(tabs=>{
  const tab=tabs[0];
  if (!Number.isInteger(tab?.id) || !tab.url) throw new Error('Select a regular web page');
  const url=new URL(tab.url);
  if (!['http:','https:'].includes(url.protocol)) throw new Error('Select a regular web page');
  target={tabId:tab.id, url:tab.url, origin:url.protocol+'//'+url.hostname+'/*'};
  attach.disabled=false;
  attach.textContent='Attach '+url.hostname;
}).catch(report);
attach.onclick=async()=>{
  if (!target) return;
  attach.disabled=true;
  detach.disabled=true;
  const chosen=target;
  try {
    const granted=await browser.permissions.request({origins:[chosen.origin]});
    if (!granted) {statusText.textContent='Page permission declined';return;}
    show(await browser.runtime.sendMessage({type:'attach',tabId:chosen.tabId,url:chosen.url}));
  } catch(error) {report(error);}
  finally {attach.disabled=false;detach.disabled=false;}
};
detach.onclick=()=>browser.runtime.sendMessage({type:'detach'}).then(show).catch(report);
browser.runtime.sendMessage({type:'status'}).then(show).catch(report);
