"""Check a trusted, locally produced candidate ZIP. Reject unsafe/duplicate paths and never extract into user state."""
import sys,os,hashlib,subprocess as sp,tempfile,json,stat,zipfile
from pathlib import Path,PurePosixPath
archive=Path(sys.argv[1]).resolve(strict=True)
with zipfile.ZipFile(archive) as z:
 names=set();exes=[];size=0
 for zi in z.infolist():
  n=zi.filename;rel=PurePosixPath(n);assert n not in names and not rel.is_absolute() and '..' not in rel.parts and '\\' not in n,n;names.add(n)
  assert not stat.S_ISLNK(zi.external_attr>>16),'link not supported by this checker: '+n
  assert not set(rel.parts).intersection({'.git','node_modules','target','.navi-workspaces'}) and rel.name not in {'.env','station.sqlite3','cookies.sqlite','key4.db','logins.json'},'unexpected private/build artifact path'
  size+=zi.file_size;assert size<1_000_000_000
  if not zi.is_dir() and rel.name=='navid' and z.open(zi).read(4)==bytes([0x7f])+b'ELF':exes.append(n)
 assert z.testzip() is None
 assert len(exes)==1,exes
 assert any(PurePosixPath(n).name=='install-navi.sh' for n in names)
 assert any(n.endswith('/apps/navi/station_launcher.py') or n=='apps/navi/station_launcher.py' for n in names)
 with tempfile.TemporaryDirectory(prefix='navi-zip-qa-') as td:
  d=Path(td);binary=d/'navid';binary.write_bytes(z.read(exes[0]));binary.chmod(0o700)
  env={'HOME':td,'NAVI_DATA_DIR':str(d/'data'),'NAVI_RUNTIME_DIR':str(d/'run'),'PATH':'/usr/bin:/bin'}
  v=sp.run([str(binary),'--version'],capture_output=True,cwd=d,env=env,timeout=4,text=True);assert v.returncode==0,v.stderr
  s=sp.run([str(binary),'runtime','status'],capture_output=True,cwd=d,env=env,timeout=4,text=True);assert s.returncode==0 and json.loads(s.stdout)['active_browser_grants']==0
  print(json.dumps({'zip_sha256':hashlib.file_digest(archive.open('rb'),'sha256').hexdigest(),'zip_bytes':archive.stat().st_size,'members':len(names),'unpacked_bytes':size,'crc_ok':True,'payload_named_navids':exes,'navid_sha256':hashlib.file_digest(binary.open('rb'),'sha256').hexdigest(),'extracted_version':v.stdout.strip(),'extracted_runtime_zero_default_browser_grants':True},indent=2))
