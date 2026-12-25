/* Offline station DOM interactions; not a rendered desktop or a live daemon.
 * Run with NAVI_TEST_JSDOM=/absolute/path/to/jsdom node this-file.cjs. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM,VirtualConsole}=require(process.env.NAVI_TEST_JSDOM||'jsdom');
const ui=path.join(__dirname,'../ui');
const html=fs.readFileSync(path.join(ui,'index.html'),'utf8');
const js=fs.readFileSync(path.join(ui,'station.js'),'utf8');
async function run(){
  const vc=new VirtualConsole();
  const errors=[];vc.on('jsdomError',e=>errors.push(String(e)));
  const dom=new JSDOM(html,{url:'https://fixture.invalid/',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:vc});
  try {
    const w=dom.window, q=id=>w.document.getElementById(id), queued=[];
    w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
    w.ResizeObserver=class{observe(){} unobserve(){} disconnect(){}};
    w.HTMLElement.prototype.scrollIntoView=function(){};
    let busy=true,scope='personal',pendingCancel=null;
    w.naviHost={isolated:true};
    let stageCountAtReady;

    function status(){return {settings:{},events:[],projects:[],sessions:[],workspace:scope?{mode:scope}:undefined,busy,seq:0};}
    w.webkit={messageHandlers:{navi:{postMessage(raw){
      const m=JSON.parse(raw);queued.push(m);
      if(m.type==='ready'){stageCountAtReady=w.document.querySelectorAll('script[src="scene.bundle.js"]').length;return}
      if(m.type!=='rpc')return;
      const op=m.request.op;
      if(op==='cancel'){pendingCancel=m.ticket;return}
      const result=op==='desk'?{ok:false,error:'Choose Attach in the target tab.'}:op==='status'?status():op==='ping'?{}:op==='messages'?{messages:[]}:op==='profiles'?[]:{};
      w.queueMicrotask(()=>w.navi.reply(m.ticket,{ok:true,result}));
    }}}};
    w.eval(js);
    async function settle(){await new Promise(r=>setTimeout(r,25))}
    await settle();
    assert.equal(stageCountAtReady,0);
    assert.equal(q('boot').hidden,true);
    assert.equal(q('workspace-badge').textContent,'This PC');
    assert.equal(q('stop').hidden,false);
    q('stop').click(); q('stop').click();
    assert.equal(q('stop').textContent,'Stopping…');assert.equal(q('stop').disabled,true);
    assert.equal(queued.filter(x=>x.request?.op==='cancel').length,1);
    w.navi.reply(pendingCancel,{ok:false,error:'not confirmed'});await settle();
    assert.equal(q('stop').disabled,false);assert.equal(q('stop').hidden,false);
    q('stop').click();busy=false;w.navi.reply(pendingCancel,{ok:true,result:{stopped:true,interrupted:true}});await settle();
    assert.equal(q('stop').hidden,true);
    assert.equal(q('workspace-badge').dataset.mode,'personal');
    q('account-links').querySelector('button').click();await settle();
    assert.equal(q('toast').textContent,'Choose Attach in the target tab.');
    scope=null; w.navi.push(status()); await settle();
    assert.equal(q('workspace-badge').dataset.mode,'unknown');
    assert(!errors.length,errors.join('; '));
    console.log('PASS station DOM: UI before scene; verified scope; busy Stop; duplicate suppression; failed Stop retry; confirmed idle; no stale scope.');
  }finally{dom.window.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
