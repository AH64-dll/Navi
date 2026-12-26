/* Real Chromium DOM, stock sandbox and an offline browser-intercepted synthetic page.
   Runs the distributed Firefox content script in a normal web page with a simulated runtime message port.
   NOT a Firefox extension deployment, native station, cloud model, voice, GPU or full workflow benchmark. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.NAVI_TEST_PLAYWRIGHT||'playwright');
async function main(){
 const html='<!doctype html><title>Navi controlled settings</title><style>body{font:22px sans-serif;padding:24px}button{font:inherit;padding:15px}input{display:block}</style><main><h1 id="view">Home</h1><button id="toggle">Open Settings</button><input type="password" aria-label="Fixture secret" value="QA-LOCAL-PRIVATE"></main><script>const button=document.querySelector("#toggle"),header=document.querySelector("#view");window.clickCount=0;button.onclick=()=>{window.clickCount++;const open=header.textContent==="Home";header.textContent=open?"Settings":"Home";button.textContent=open?"Close Settings":"Open Settings"};</script>';
 const src=path.resolve(process.argv[2]||'.'),exe=process.env.NAVI_TEST_CHROMIUM;
 if(!exe)throw Error('Set NAVI_TEST_CHROMIUM to a separately installed test Chromium');
 const browser=await chromium.launch({executablePath:exe,headless:true,chromiumSandbox:true,args:['--disable-background-networking']});
 try{
  const context=await browser.newContext({viewport:{width:1000,height:680},offline:true,serviceWorkers:'block'});
  const page=await context.newPage();let requests=0;const unexpected=[];
  await context.route('**/*',route=>{if(route.request().url()==='https://navi-fixture.invalid/'){requests++;return route.fulfill({status:200,contentType:'text/html',body:html});}unexpected.push('unexpected fixture request');return route.abort();});
  await page.goto('https://navi-fixture.invalid/');await page.bringToFront();assert(await page.locator('#toggle').isVisible());assert(await page.evaluate(()=>document.hasFocus()));
  await page.evaluate(()=>{window.browser={runtime:{onMessage:{addListener:f=>{window.qaNaviMessage=f}}}}});
  await page.addScriptTag({path:path.join(src,'apps/navi/browser/content.js')});
  const res=await page.evaluate(async()=>{
   const fn=window.qaNaviMessage;let samples=[],painted=[],state='Home',name='Open Settings';
   const ok=(v,why)=>{if(!v)throw Error(why)};ok(typeof fn==='function','no real content listener');
   for(let i=-2;i<32;i++){
    const a=await fn({type:'observe'});const ref=a.elements.find(x=>x.name===name)?.ref;ok(ref,'not found');ok(!JSON.stringify(a).includes('QA-LOCAL-PRIVATE'),'sensitive value');
    const count=window.clickCount;
    const expired=await fn({type:'click',document:a.document,ref,expires:Date.now()-1});
    ok(!expired.ok&&window.clickCount===count,'expired target clicked');
    const start=performance.now(), r=await fn({type:'click',document:a.document,ref,expires:Date.now()+3000});const clicked=performance.now();ok(r.ok,'click refused:'+r.error);
    state=state==='Home'?'Settings':'Home';name=state==='Home'?'Open Settings':'Close Settings';
    const b=await fn({type:'observe'});ok(b.elements.some(x=>x.name===name)&&document.getElementById('view').textContent===state,'no state readback');
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const rect=document.getElementById('view').getBoundingClientRect();ok(rect.width>0&&rect.height>0,'no layout');if(i>=0){samples.push(clicked-start);painted.push(performance.now()-start);}
   }
   const a=await fn({type:'observe'});const ref=a.elements.find(x=>x.name===name).ref;
   document.getElementById('toggle').textContent='Preference changed';const before=window.clickCount;
   const stale=await fn({type:'click',document:a.document,ref,expires:Date.now()+3000});ok(!stale.ok&&stale.error.includes('changed')&&window.clickCount===before,'stale target clicked');
   return {click_ms:samples,click_to_2raf_readback_ms:painted,total_including_warmups:window.clickCount,stale_rename_refused:true};
  });
  assert.equal(requests,1);assert(!unexpected.length);assert.equal(res.total_including_warmups,34);
  const pct=(arr,p)=>+[...arr].sort((a,b)=>a-b)[Math.ceil(arr.length*p)-1].toFixed(3);
  console.log(JSON.stringify({scope:'real Chromium browser DOM/visibility/focus/click/layout; compiled content script, stub extension port; offline synthetic page, stock browser sandbox; NOT Firefox/full station/hardware',chromium:browser.version(),n:32,warmups:2,external_requests:0,verified_clicks:32,stale_rename_refused:true,click_dispatch_median_ms:pct(res.click_ms,.5),click_dispatch_p95_ms:pct(res.click_ms,.95),click_and_two_frames_median_ms:pct(res.click_to_2raf_readback_ms,.5),click_and_two_frames_p95_ms:pct(res.click_to_2raf_readback_ms,.95),raw:res},null,2));
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
