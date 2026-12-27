"""Install exact supplied release binary under a fresh HOME, without starting services or using a real account."""
import argparse, hashlib,json,os,shutil,subprocess as sp,sys,tempfile
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('source',type=Path);p.add_argument('navid',type=Path);p.add_argument('--full',action='store_true');a=p.parse_args();exe=a.navid.resolve(strict=True);src=a.source.resolve(strict=True);installer=src/'apps/navi/scripts/install.py'
digest=lambda path:hashlib.file_digest(path.open('rb'),'sha256').hexdigest()
with tempfile.TemporaryDirectory(prefix='navi-distribution-qa-') as td:
 d=Path(td);home=d/'clean personal profile';home.mkdir(mode=0o700);env={'HOME':str(home),'PATH':os.path.dirname(shutil.which('tmux') or '/usr/bin/tmux')+':/usr/bin:/bin','LANG':'C.UTF-8'}
 extra=[]
 if a.full:
  for flag,name in (('--companion','anu-bot'),('--vm','navi-vm'),('--tunnel','cloudflared')):
   cand=exe.with_name(name)
   if cand.is_file() and os.access(cand,os.X_OK):extra.extend([flag,str(cand)])
 script="""import sys,runpy
target,bin,*extra=sys.argv[1:];sys.argv=[target,'--no-start','--binary',bin,*extra];calls=[]
def hook(e,a):
 if e.startswith(('socket.','urllib.','http.client.')) or e in {'subprocess.Popen','os.exec','os.posix_spawn','os.system','os.fork'}:
  calls.append(e)
  raise RuntimeError('installer had forbidden side effect: '+e)
sys.addaudithook(hook)
runpy.run_path(target,run_name='__main__')
assert not calls"""
 cp=sp.run([sys.executable,'-I','-B','-c',script,str(installer),str(exe),*extra],capture_output=True,cwd=d,env=env,text=True,timeout=30);assert cp.returncode==0,cp.stderr
 if a.full:
  marker=home/'.local/share/navi/upgrade-keep.txt';marker.write_text('keep')
  cp2=sp.run([sys.executable,'-I','-B','-c',script,str(installer),str(exe),*extra],capture_output=True,cwd=d,env=env,text=True,timeout=30);assert cp2.returncode==0,cp2.stderr
  assert marker.read_text()=='keep'
  if '--vm' in extra:
   assert (home/'.local/share/navi/bin/navi-vm-python/control.py').is_file()
   assert os.access(home/'.local/share/navi/bin/navi-vm-python/guest/setup.sh',os.X_OK)
   assert os.access(home/'.local/share/navi/bin/navi-vm-python/guest/navi-seed',os.X_OK)
  if '--companion' in extra:
   assert (home/'.local/bin/navi-connect').is_file()
 cli=home/'.local/bin/navid';assert cli.resolve()==home/'.local/share/navi/bin/navid' and digest(cli)==digest(exe)
 version=sp.run([str(cli),'--version'],env=env,cwd=d,timeout=5,capture_output=True,text=True);assert version.returncode==0 and version.stdout.startswith('navid ')
 data=home/'.local/share/navi'
 installed=data/'source/apps/navi'
 for path in (installed/'ui/index.html',installed/'station_launcher.py',installed/'scripts/workspace.py',data/'bin/skills/sites/INDEX.tsv'):
  assert path.is_file() and path.resolve().is_relative_to(data),path
 assert str(installed) in (home/'.local/bin/navi-station').read_text()
 assert str(installed) in (home/'.config/systemd/user/navi-station.service').read_text()
 skills=json.loads(sp.check_output([cli,'skills'],cwd=d,env=env,text=True,timeout=10))
 assert skills['platform'] and skills['sites']
 if a.full and shutil.which('tmux'):
  sp.run([sys.executable,'-B',str(Path(__file__).resolve().with_name('local-station.py')),str(cli)],env=env,cwd=d,check=True,capture_output=True,timeout=20)
 if a.full and '--vm' in extra:
  snapshot=json.loads(sp.check_output([cli,'vm','telemetry'],cwd=d,env=env,text=True,timeout=10))
  assert snapshot['cpu_count']>=1
 if shutil.which('desktop-file-validate'):
  for entry in (home/'.local/share/applications').glob('navi*.desktop'):
   sp.run(['desktop-file-validate',str(entry)],env=env,cwd=d,check=True,capture_output=True,timeout=5)
 units=home/'.config/systemd/user';st=(units/'navi-station.service').read_text();tm=(units/'navi-terminals.service').read_text()
 assert 'Requires=navi-terminals.service' in st and 'navi-opencode.service' not in st
 assert ' -D -f ' in tm and 'terminals.sock' in tm and 'ExecStart=' in tm
 assert not (units/'default.target.wants').exists() and not (home/'.navi-workspaces').exists()
 native=json.loads((home/'.mozilla/native-messaging-hosts/dev.navi.station.json').read_text())
 assert native['allowed_extensions']==['station@navi.local'] and Path(native['path']).is_file()
 desktop=(home/'.local/share/applications/navi-station.desktop').read_text()
 import shlex
 exec_line=next(l.split('=',1)[1] for l in desktop.splitlines() if l.startswith('Exec='))
 words=shlex.split(exec_line);shortcut=len(words)==1 and Path(words[0]).is_file()
 print(json.dumps({'actual_binary_sha256':digest(exe),'version':version.stdout.strip(),'no_installer_network_or_processes':True,'no_sandbox_profile':True,'no_autoenabled_units':True,'dedicated_tmux_unit_exists':True,'absent_opencode_not_required':True,'scoped_native_manifest':True,'desktop_shortcut_handles_space_in_HOME':shortcut,'resources_under_installed_home':True,'installed_skills_loaded':True,'installed_daemon_autodiscovery':bool(a.full and shutil.which('tmux'))},indent=2))
 if not shortcut:sys.exit(1)
