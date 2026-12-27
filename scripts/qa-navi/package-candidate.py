#!/usr/bin/env python3
"""Assemble a Linux source + executable candidate from committed files only.
Works in a private checkout; never reads HOME or user profiles. Do not include
historical personal screenshots, logs, old release artifacts or the build cache.
"""
import argparse, hashlib, io, json, os, stat, subprocess, zipfile
from pathlib import Path

def sha(data): return hashlib.sha256(data).hexdigest()
def shell(*args): return subprocess.check_output(args)
def main():
    ap=argparse.ArgumentParser()
    for n in ('repo','binary','reports','notices','out'): ap.add_argument(n,type=Path)
    ap.add_argument('--base',default='4a8793f292581e9852a3caffc20195fd59eb4d14')
    a=ap.parse_args()
    r=a.repo.resolve(); rev=shell('git','-C',str(r),'rev-parse','HEAD').decode().strip()
    clean=shell('git','-C',str(r),'status','--short','--untracked-files=no').strip()
    if clean: raise SystemExit('Refusing tracked dirty tree')
    tree=shell('git','-C',str(r),'ls-tree','-r','-z',rev).split(b'\0')
    binbytes=a.binary.read_bytes()
    if binbytes[:4]!=b'\x7fELF': raise ValueError('Not an ELF binary')
    with zipfile.ZipFile(a.notices) as nz:
        if nz.testzip() is not None or 'dependency-licenses.json' not in nz.namelist(): raise ValueError('bad notices')
    stage={}
    def add(name,data,mode=0o644):
        if name.startswith('/') or '..' in Path(name).parts or name in stage or not data: raise ValueError(name)
        stage[name]=(data,mode)
    for row in tree:
        if not row:continue
        info,n=row.split(b'\t',1); name=n.decode(); mode,typ,oid=info.split()
        if typ!=b'blob' or mode not in (b'100644',b'100755'): continue
        if name.startswith(('apps/navi/evidence/','apps/navi/plans/','apps/navi/docs/station.jpg')): continue
        keep=name in ('LICENSE','Cargo.toml','Cargo.lock','README.md','README-legacy-pi.md','tsconfig.base.json')
        keep|=name.startswith(('skills/','crates/','apps/navi/','packages/navi/browser/content/','packages/navi/src/protocol/','scripts/qa-navi/','.github/workflows/ci.yml'))
        keep|=name.startswith(('scripts/smoke-native-stream','scripts/qa-native-stream'))
        if not keep:continue
        data=shell('git','-C',str(r),'cat-file','blob',oid.decode())
        if data:add('source/'+name,data,0o755 if mode==b'100755' else 0o644)
    patch=shell('git','-C',str(r),'diff','--binary',a.base,rev)
    add('Navi-candidate.patch',patch)
    add('bin/navid',binbytes,0o755)
    add('licenses/third-party.zip',a.notices.read_bytes())
    add('LICENSE', (r/'LICENSE').read_bytes())
    add('install-navi.sh',b'''#!/bin/sh
set -eu
if [ "$(uname -s)" != Linux ] || [ "$(uname -m)" != x86_64 ]; then
  echo "This prebuilt requires x86-64 Linux. No change made." >&2
  exit 1
fi
cd -- "$(dirname -- "$0")"
if ! ./bin/navid --version >/dev/null; then
  echo "This binary cannot run on your Linux installation. No changes made; see START-HERE.md for source builds." >&2
  exit 1
fi
exec python3 -B source/apps/navi/scripts/install.py --binary "$PWD/bin/navid" --no-start
''',0o755)
    appdir='Navi-Linux-Candidate'
    for p in sorted(a.reports.iterdir()):
        if not p.is_file() or p.is_symlink():continue
        if p.suffix not in ('.json','.md','.txt') and p.name not in ('station-preview.png',):continue
        add('START-HERE.md' if p.name=='START-HERE.md' else 'verification/'+p.name,p.read_bytes())
    if 'START-HERE.md' not in stage: raise SystemExit('START-HERE.md required')
    add('BUILD.json',(json.dumps({'name':'Navi Linux candidate','source_revision':rev,'upstream_base':a.base,'target':'x86_64-unknown-linux-gnu','binary_sha256':sha(binbytes),'binary_bytes':len(binbytes),'source':'buildable Navi subset plus complete private patch against upstream_base','not_included':['optional Bubblewrap','Firefox, Xephyr','AI weights','personal profiles, tokens, or settings','Windows executable']},indent=2)+'\n').encode())
    hashes=''.join(sha(v[0])+'  '+n+'\n' for n,v in sorted(stage.items()))
    add('SHA256SUMS',hashes.encode())
    a.out.parent.mkdir(parents=True,exist_ok=True)
    # Fixed archive headers avoid nondeterministic file dates and unstable mode bits.
    with zipfile.ZipFile(a.out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=8) as z:
        for n,(data,mode) in sorted(stage.items()):
            i=zipfile.ZipInfo(appdir+'/'+n,(2026,12,21,0,0,0));i.create_system=3;i.external_attr=(stat.S_IFREG|mode)<<16;i.compress_type=zipfile.ZIP_DEFLATED;z.writestr(i,data)
    with zipfile.ZipFile(a.out) as z:
        assert z.testzip() is None and len(z.namelist())==len(stage)
        for n,(data,mode) in stage.items():
            entry=z.getinfo(appdir+'/'+n)
            assert sha(z.read(entry))==sha(data) and ((entry.external_attr>>16)&0o777)==mode
    print(json.dumps({'archive':a.out.name,'bytes':a.out.stat().st_size,'entries':len(stage),'sha256':sha(a.out.read_bytes()),'binary_sha256':sha(binbytes),'source_revision':rev},indent=2))
if __name__=='__main__': main()
