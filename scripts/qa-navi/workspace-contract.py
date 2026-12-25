"""Linux launcher contract. --qualify-native demands verified *real* isolation, daemon and Firefox.
No downloads; all accounts/state are fictional. Never launch the personal station on this machine."""
import argparse,os,sys,subprocess as sp,tempfile,json
from pathlib import Path
from unittest.mock import patch
p=argparse.ArgumentParser(description=__doc__);p.add_argument('source',type=Path);p.add_argument('binary',type=Path);p.add_argument('--qualify-native',action='store_true');a=p.parse_args()
app=(a.source/'apps/navi').resolve();helper=app/'scripts/workspace.py';bin=a.binary.resolve(strict=True)
checks={};result={'checks':checks,'used_real_personal_profile':False,'used_live_accounts':False}
with tempfile.TemporaryDirectory(prefix='navi-qa-') as td:
 d=Path(td); home=d/'home';home.mkdir(mode=0o700)
 env={'HOME':str(home),'NAVI_BINARY':str(bin),'NAVI_TEST_BINARY':str(bin),'NAVI_APP_DIR':str(app),'PATH':'/usr/bin:/bin','LANG':'C.UTF-8'}
 def h(*args):
  c=sp.run([sys.executable,'-I','-B',str(helper),*args],env=env,cwd=d,timeout=65,text=True,capture_output=True)
  return c.returncode,json.loads(c.stdout)
 audit="""import sys,runpy,json
script=sys.argv[1];sys.argv=[script,'setup'];seen=[]
def audit(e,a):
 if e.startswith(('socket.','http.client.','urllib.')) or e in {'subprocess.Popen','os.posix_spawn','os.system','os.exec','os.fork'}:
  seen.append(e)
  raise RuntimeError('decline tried '+e)
sys.addaudithook(audit)
try:runpy.run_path(script,run_name='__main__')
except SystemExit as e:assert e.code==0
print(json.dumps(seen))"""
 x=sp.run([sys.executable,'-I','-B','-c',audit,str(helper)],env=env,cwd=d,capture_output=True,text=True,timeout=12)
 assert x.returncode==0,x.stderr
 status,ledger=map(json.loads,x.stdout.splitlines());assert status['declined'] and ledger==[] and not list(home.iterdir());checks['actual decline/no Python network or process API calls/no profile']=True
 code,status=h('status','qa');assert code==0 and not status['ready'] and not list(home.iterdir());checks['unused profile status is read-only']=True
 code,probe=h('probe');assert code==0 and isinstance(probe['ready'],bool) and not list(home.iterdir());result['local_runtime_probe']=probe
 if not probe['ready']:
  code,status=h('sandbox','qa');assert code!=0 and status['ready'] is False and not list(home.iterdir());checks['real unavailable sandbox refuses/no personal fallback or profile creation']=True
 sys.path.insert(0,str(app));import station_launcher as launch
 ready={'name':'default','mode':'sandbox','ready':True,'os_sandbox':True,'data_dir':'/example/private/data','runtime_dir':'/example/private/runtime'}
 def err(f,*args):
  try:f(*args)
  except RuntimeError:return
  raise AssertionError('expected Safe refusal')
 def scenario(install,present,record):
  def fake(*argv,**kw):
   record.append(argv)
   return {'probe':{'installed':present,'ready':False},'sandbox':ready,'setup':{'ready':True}}[argv[0]]
  if install and not present:return launch.start_sandbox(True,fake)
  err(launch.start_sandbox,install,fake)
 called=[];scenario(False,False,called);assert called==[('probe',)];checks['chooser decline/no setup call [fixture]']=True
 called=[];v=scenario(True,False,called);assert v['NAVI_WINDOW_MODE']=='sandbox' and called==[('probe',),('setup','--yes'),('sandbox','default')];checks['chooser yes allows only prompted setup [fixture]']=True
 called=[];scenario(True,True,called);assert called==[('probe',)];checks['no reinstall on unusable installed runtime [fixture]']=True
 def fake(cmd,**kw):
  assert cmd[1:]==['rpc','{"op":"ping"}'] and kw['env']['NAVI_WINDOW_MODE']=='personal'
  assert not any(k in kw['env'] for k in ['NAVI_ISOLATED','NAVI_DATA_DIR','NAVI_RUNTIME_DIR'])
  return sp.CompletedProcess(cmd,0,json.dumps({'ok':True,'result':{'workspace':{'mode':'personal'}}}),'')
 with patch.dict(os.environ,dict(env,NAVI_ISOLATED='1',NAVI_DATA_DIR='/fixture/isod',NAVI_RUNTIME_DIR='/fixture/isor'),clear=True),patch.object(launch.subprocess,'run',fake):
  assert launch.start_this_pc()['NAVI_WINDOW_MODE']=='personal'
 checks['This PC selects personal after decline [fixture]']=True
 if a.qualify_native:
  if not probe['ready']:
   result['native']='BLOCKED: supported Linux isolation runtime required; zero native passes';print(json.dumps(result,indent=2));sys.exit(2)
  started=False
  try:
   code,info=h('sandbox','qa');assert code==0 and info['ready'] and info['os_sandbox'];started=True
   assert Path(info['home_dir']).is_relative_to(home) and Path(info['browser_dir']).is_relative_to(home)
   code,ack=h('rpc','qa','{"op":"ping"}');assert code==0 and ack['result']['workspace']=={'mode':'sandbox','name':'qa','os_sandbox':True}
   code,receipt=h('practice','qa');assert code==0 and receipt['verified'] and receipt['opened']=='settings',receipt
   result['live_Firefox_settings_receipt']=receipt
  finally:
   if started:
    code,reply=h('stop','qa');assert code==0 and reply['ok']
  checks['real sandbox service/Firefox/Settings/stop']=True
 else:result['native']='not run. --qualify-native is mandatory for a native pass.'
print(json.dumps(result,indent=2))
