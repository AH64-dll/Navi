// Runs the two actual extension bundles against a simulated WebExtensions port and page.
// Zero sockets, accounts or web requests. Timings are fixture queue-to-confirmed-state only.
import {readFileSync} from 'node:fs';import {join} from 'node:path';import vm from 'node:vm';
import {webcrypto} from 'node:crypto';import assert from 'node:assert/strict';
const root=process.argv[2],n=Number(process.argv[3]||32);assert(root && Number.isInteger(n)&&n>=1&&n<=500);
const bundle=name=>readFileSync(join(root,'apps/navi/browser',name),'utf8'),sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>performance.now();
const event=()=>{let f;return {addListener:g=>{f=g},fire:(...x)=>f?.(...x)};};
const secret='qa-FICTIONAL-password',query='fixture-session-marker';
const doc={location:{href:'https://navi-fixture.invalid/home?x='+query},title:'Navi QA',visibilityState:'visible',hasFocus:()=>true,defaultView:{innerWidth:900,innerHeight:550,getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'})}};
const app={screen:'home',clicks:0};
class El {
 constructor(name,props={}){Object.assign(this,{localName:name,tagName:name.toUpperCase(),ownerDocument:doc,parentElement:null,isConnected:true,nodeType:1,children:[],childNodes:[],props});}
 add(c){this.children.push(c);this.childNodes.push(c);c.parentElement=this;return c;}getAttribute(k){return this.props[k]??null;}hasAttribute(k){return Object.hasOwn(this.props,k);}getRootNode(){return doc;}getBoundingClientRect(){return {left:1,top:5,width:72,height:24};}
 focus(){doc.activeElement=this;}click(){if(this===button){app.clicks++;app.screen=app.screen==='home'?'settings':'home';this.props['aria-label']=app.screen==='home'?'Open Settings':'Close Settings';}}
}
doc.body=doc.documentElement=new El('body');const button=doc.body.add(new El('button',{'aria-label':'Open Settings'}));doc.body.add(new El('input',{type:'password',value:secret,'aria-label':secret}));
const make=o=>vm.createContext({console,URL,TextEncoder,crypto:webcrypto,performance,Date,queueMicrotask,structuredClone,...o});
const contentMsg=event(),popup=event(),portMsg=event(),disconnected=event(),updated=event(),removed=event();
const content=make({document:doc,HTMLElement:El,browser:{runtime:{onMessage:contentMsg}}});
let snap=null,pending=null,queued=null,consumer=null,waitCapable=false;const timers=new Set();
function reply(holder,ticket){clearTimeout(holder.timer);pending=null;setImmediate(()=>portMsg.fire({ok:true,result:ticket}));}
function enqueue(action,duration=3000){
 const ticket=webcrypto.randomUUID(),t0=now();const next={ticket,expires:Date.now()+duration,action};
 const p=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Unconfirmed action')),5000);consumer={ticket,done:(r,s)=>{clearTimeout(timer);resolve({r,s,ms:now()-t0});}};});
 assert.equal(queued,null);if(pending)reply(pending,next);else queued=next;return p;
}
const port={onDisconnect:disconnected,onMessage:portMsg,postMessage(msg){
 assert.equal(msg.op,'browser_sync');const p=msg.params||{};if(p.snapshot){snap=p.snapshot;const json=JSON.stringify(snap);assert(!json.includes(secret)&&!json.includes(query));}
 if(p.result){assert.equal(p.result.ticket,consumer?.ticket);const c=consumer;consumer=null;c.done(p.result,snap);}
 assert.equal(pending,null);const hold={};if(queued){const t=queued;queued=null;reply(hold,t);}
 else if(p.wait_ms>0){waitCapable=true;pending=hold;hold.timer=setTimeout(()=>reply(hold,null),Math.min(1500,p.wait_ms));}
 else reply(hold,null);
}};
let nextGetDelay=null;const tab={id:12,windowId:1,title:doc.title,url:doc.location.href,active:true};
const runtime={id:'qa-ext',getURL:x=>'moz-extension://qa-fixture/'+x,onMessage:popup,connectNative:()=>port};const sender={id:runtime.id,url:runtime.getURL('popup.html')};
const browser={runtime,tabs:{onUpdated:updated,onRemoved:removed,query:async()=>[tab],get:async()=>{if(nextGetDelay){let fn=nextGetDelay;nextGetDelay=null;await fn();}return tab;},update:async()=>tab,sendMessage:async(id,message)=>{assert.equal(id,tab.id);return contentMsg.fire(message);}},windows:{update:async()=>{}},permissions:{contains:async({origins})=>origins.length===1&&origins[0]==='https://navi-fixture.invalid/*',remove:async()=>true},scripting:{executeScript:async()=>vm.runInContext(bundle('content.js'),content)},action:{openPopup:async()=>{}}};
const wrap=f=>(...args)=>{const t=f(...args);timers.add(t);return t;};const background=make({browser,setTimeout:wrap(setTimeout),setInterval:wrap(setInterval),clearTimeout,clearInterval,Promise});
async function until(f){const t=now();while(!f()){assert(now()-t<5000,'waiting for attached document timed out');await sleep(10);}}
try{
 vm.runInContext(bundle('background.js'),background);await until(()=>pending);reply(pending,null);await sleep(20);await popup.fire({type:'attach',tabId:tab.id,url:tab.url},sender);await until(()=>snap?.elements?.some(x=>x.name==='Open Settings'));
 const sample=[];let seed=7831;
 for(let i=-2;i<n;i++){
  seed=(seed*16807)%2147483647;await sleep(seed%330);
  const name=app.screen==='home'?'Open Settings':'Close Settings',other=name==='Open Settings'?'Close Settings':'Open Settings', ref=snap.elements.find(x=>x.name===name)?.ref,count=app.clicks;assert(ref);
  const r=await enqueue({type:'click',tab:tab.id,document:snap.document,ref});assert(r.r.ok);assert.equal(app.clicks,count+1);assert(r.s.elements.some(e=>e.name===other),'page state did not change');if(i>=0)sample.push(r.ms);
 }
 const ref=snap.elements[0].ref,document=snap.document,count=app.clicks;button.props['aria-label']='Save preferences';
 const stale=await enqueue({type:'click',tab:tab.id,document,ref});assert(!stale.r.ok && app.clicks===count);
 const expired=await enqueue({type:'click',tab:tab.id,document:snap.document,ref:snap.elements[0].ref},-10);assert(!expired.r.ok && app.clicks===count);
 await popup.fire({type:'detach'},sender);const detached=await enqueue({type:'click',tab:tab.id,document,ref});assert(!detached.r.ok&&app.clicks===count);
 const extra={}; if(process.argv.includes('--edges')){const out=await enqueue({type:'attach',tab:tab.id});assert(!out.r.ok);extra.no_native_auto_attach=true; await popup.fire({type:'attach',tabId:tab.id,url:tab.url},sender); await until(()=>snap?.attached===tab.id&&snap.elements?.some(x=>x.name==='Save preferences')); let grabbed,released;const entered=new Promise(r=>grabbed=r),gate=new Promise(r=>released=r);nextGetDelay=async()=>{grabbed();await gate;}; const inFlight=enqueue({type:'click',tab:tab.id,document:snap.document,ref:snap.elements[0].ref}); await Promise.race([entered,sleep(1800).then(()=>{throw Error('in-flight tab query not observed')})]); await popup.fire({type:'detach'},sender); released(); const completed=await inFlight;assert(!completed.r.ok && app.clicks===count);extra.detach_while_action_pending=true; }
 const sorted=[...sample].sort((a,b)=>a-b),pct=p=>+sorted[Math.ceil(sorted.length*p)-1].toFixed(2);
 console.log(JSON.stringify({scope:'compiled extension + simulated tab/DOM/native port, real elapsed wall clock; not real browser/desktop/IPC/voice latency',n,extra,warmups:2,verified_actions:n,wait_capable:waitCapable,median_ms:pct(.5),p95_ms:pct(.95),max_ms:pct(1),stale_refused:true,expired_refused:true,detached_refused:true,private_fixture_content_omitted:true,raw_ms:sample.map(x=>+x.toFixed(2))},null,2));
}finally{for(const t of timers){clearTimeout(t);clearInterval(t);}if(pending)clearTimeout(pending.timer);}
process.exit(0);
