/* Actual offline Chromium layout + input, not a GTK/Wayland or real-daemon test.
   Stock browser sandbox is mandatory. Only the dedicated temp profile is used. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.NAVI_TEST_PLAYWRIGHT||'playwright');
async function test(){
  if(!process.env.NAVI_TEST_CHROMIUM)throw Error('Set NAVI_TEST_CHROMIUM to your test Chromium executable.');
  const browser=await chromium.launch({executablePath:process.env.NAVI_TEST_CHROMIUM,
    chromiumSandbox:true,headless:true,args:['--disable-background-networking']});
  const captured=[];
  try{
    for(const [width,height] of [[1280,800],[960,640],[720,560]]){
      const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',offline:true});
      try{
        const page=await context.newPage(),errors=[];
        page.on('pageerror',error=>errors.push(String(error)));
        await page.addInitScript(()=>{
          let busy=false;
          window.naviHost={isolated:true};
          window.webkit={messageHandlers:{navi:{postMessage(raw){
            const {type,request:r,ticket}=JSON.parse(raw);
            if(type!=='rpc')return;
            const status={workspace:{mode:'isolated_test',os_sandbox:false},settings:{},busy,sessions:[],projects:[],events:[]};
            const payload=r.op==='status'?status:r.op==='ping'?{}:r.op==='profiles'?[]:r.op==='messages'?{messages:[]}:{};
            queueMicrotask(()=>window.navi.reply(ticket,{ok:true,result:payload}));
          }}}};
        });
        const start=Date.now();
        const ui=path.resolve(__dirname,'../ui');
        await context.route('**/*',route=>{
          const url=new URL(route.request().url());
          if(url.origin!=='https://navi-station.invalid')return route.abort();
          const local=path.resolve(ui,'.'+url.pathname);
          if(!local.startsWith(ui+path.sep)||!fs.existsSync(local)||!fs.statSync(local).isFile())return route.abort();
          return route.fulfill({path:local});
        });
        await page.goto('https://navi-station.invalid/index.html');
        await page.waitForFunction(()=>document.querySelector('#workspace-badge')?.textContent==='Isolated test');
        const settings=page.locator('#empty-settings');
        await settings.click();
        await page.waitForFunction(()=>document.getElementById('settings-dialog').open);
        await page.locator('#settings-cancel').click();
        assert(!await page.locator('#settings-dialog').evaluate(e=>e.open));
        const result=await page.evaluate(()=>{
          const bbox=id=>{const r=document.getElementById(id).getBoundingClientRect();return [r.x,r.y,r.right,r.bottom].map(Math.round)};
          const bounds=bbox('chat-form'),scope=bbox('workspace-badge');
          const v={width:innerWidth,height:innerHeight}, command=bbox('command');
          return {v,bounds,scope,command,renderer:document.querySelector('canvas').dataset.renderer||'pending',
           ok:[bounds,scope,command].every(([x,y,right,bottom])=>x>=0&&y>=0&&right<=v.width&&bottom<=v.height)};
        });
        assert(result.ok,JSON.stringify(result));assert(!errors.length,errors.join(';'));
        const out=process.env.NAVI_TEST_SHOTS;
        if(out){fs.mkdirSync(out,{recursive:true});await page.screenshot({path:path.join(out,'station-'+width+'.png')})}
        captured.push({...result,elapsedHarnessMs:Date.now()-start});
      }finally{await context.close()}
    }
  }finally{await browser.close()}
  console.log(JSON.stringify(captured,null,2));
}
test().catch(e=>{console.error(e);process.exitCode=1});
