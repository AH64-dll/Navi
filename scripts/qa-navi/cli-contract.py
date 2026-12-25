"""Verify the public navid binary without a real account, daemon or vendor."""
import json, os, subprocess as sp, sys, tempfile
from pathlib import Path
bin=Path(sys.argv[1]).resolve(strict=True); passed=[]
with tempfile.TemporaryDirectory(prefix='navi-cli-qa-') as td:
 d=Path(td)
 for n in ['data','config','cache','state','run','home','project']:(d/n).mkdir(mode=0o700)
 env={'HOME':str(d/'home'),'XDG_CONFIG_HOME':str(d/'config'),'XDG_DATA_HOME':str(d/'data'),'NAVI_DATA_DIR':str(d/'data'),'XDG_RUNTIME_DIR':str(d/'run'),'NAVI_RUNTIME_DIR':str(d/'run'),'XDG_STATE_HOME':str(d/'state'),'XDG_CACHE_HOME':str(d/'cache'),'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'}
 def call(*argv,inp='',ok=True):
  p=sp.run([str(bin),*argv],cwd=d/'project',env=env,input=inp,timeout=6,capture_output=True,text=True);assert (p.returncode==0)==ok,p.stderr;return p.stdout
 def yes(test,cond):assert cond,test;passed.append(test)
 yes('version',call('--version').startswith('navid '));yes('cli-help','navid mcp' in call('--help'))
 s=json.loads(call('runtime','status'));yes('runtime/zero-grant',len(s['crates'])==8 and s['active_browser_grants']==0)
 yes('codex-link','mcp' in call('link','codex').lower())
 messages=[{'id':1,'method':'initialize','params':{'protocolVersion':'2025-06-18','capabilities':{},'clientInfo':{'name':'qa','version':'1'}}},{'method':'notifications/initialized'},{'id':2,'method':'tools/list'},{'id':3,'method':'ping'},{'id':4,'method':'tools/call','params':{'name':'navi_progress','arguments':{}}},{'id':5,'method':'qa-unknown'}]
 lines=[json.loads(s) for s in call('mcp',inp=''.join(json.dumps(dict(a,jsonrpc='2.0'))+'\n' for a in messages)).splitlines()]
 yes('stdio-initialize',lines[0]['result']['protocolVersion']=='2025-06-18' and [a['id'] for a in lines]==[1,2,3,4,5])
 yes('mcp-list',{'navi_progress','navi_report_progress','navi_track_task'}<={a['name'] for a in lines[1]['result']['tools']})
 yes('mcp-ping',lines[2]['result']=={});yes('absent-daemon-no-false-pass',lines[3]['result']['isError'] is True)
 yes('unrecognized-method',lines[4]['error']['code']==-32601);call('qa-unknown-command',ok=False);passed.append('unknown-cli-command')
print(json.dumps({'passed':passed,'scope':'real program, new HOME, no vendor login/GUI/network/daemon'},indent=2))
