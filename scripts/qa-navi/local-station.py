"""Try the real station socket in disposable, explicitly non-desktop test mode.
Requires approved Linux AF_UNIX. Never starts or stops the user's personal service."""
import errno,json,os,signal,socket,subprocess as sp,sys,tempfile,time,shutil
from pathlib import Path
binary=Path(sys.argv[1]).resolve(strict=True)
app=Path(sys.argv[2]).resolve(strict=True)/'apps'/'navi' if len(sys.argv)>2 else None
def fail(s):print(json.dumps({'scope':'real isolated_test Linux IPC + CLI ping','result':'BLOCKED','reason':s}));raise SystemExit(2)
with tempfile.TemporaryDirectory(prefix='navi-station-qa-') as td:
 d=Path(td);home=d/'home';home.mkdir(mode=0o700);data=d/'data';runtime=d/'run';runtime.mkdir(mode=0o700)
 try:
  with socket.socket(socket.AF_UNIX) as s:s.bind(str(d/'probe.sock'))
 except PermissionError as e:fail('private Unix socket unavailable: '+str(e))
 tm=shutil.which('tmux')
 if not tm:fail('tmux not installed')
 env={'LANG':'C.UTF-8','PATH':os.path.dirname(tm)+':/usr/bin:/bin','HOME':str(home),'NAVI_ISOLATED':'1','NAVI_RUNTIME_DIR':str(runtime),'NAVI_DATA_DIR':str(data),'XDG_RUNTIME_DIR':str(runtime),'XDG_CONFIG_HOME':str(home/'config'),'XDG_CACHE_HOME':str(home/'cache'),'XDG_DATA_HOME':str(home/'data')}
 if app is not None:env['NAVI_APP_DIR']=str(app)
 proc=sp.Popen([str(binary),'serve'],env=env,cwd=d,stdin=sp.DEVNULL,stdout=sp.DEVNULL,stderr=sp.DEVNULL,start_new_session=True)
 try:
  end=time.monotonic()+7;ping=None
  while time.monotonic()<end and proc.poll() is None:
   p=sp.run([str(binary),'rpc','{"op":"ping"}'],env=env,cwd=d,capture_output=True,text=True,timeout=3)
   if p.returncode==0:
    r=json.loads(p.stdout)
    if r['ok'] and r['result']['pid']==proc.pid:ping=r;break
   time.sleep(.05)
  assert ping,('real station did not answer',proc.poll());absence=not any(home.glob('.mozilla/**'))
  print(json.dumps({'scope':'real Linux isolated_test daemon+public CLI, no GUI/browser/tools/vendored account','result':'PASS','pid_matches_private_daemon':True,'no_personal_profile_touched':absence}))
 finally:
  if proc.poll() is None:
   os.killpg(proc.pid,signal.SIGTERM)
   try:proc.wait(4)
   except sp.TimeoutExpired:os.killpg(proc.pid,signal.SIGKILL);proc.wait()
  sp.run([tm,'-S',str(data/'terminals.sock'),'kill-server'],env=env,cwd=d,capture_output=True,timeout=3)
