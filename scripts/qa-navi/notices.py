"""Collect all upstream license texts for resolved Linux Rust dependencies and bundled station UI."""
from pathlib import Path
import json,sys,re,zipfile
metadata,root,out=map(Path,sys.argv[1:]);data=json.loads(metadata.read_text());ids={n['id'] for n in data['resolve']['nodes']};outfiles={};listing=[]
for p in sorted([x for x in data['packages'] if x['id'] in ids and x['source']],key=lambda x:(x['name'],x['version'])):
 prefix=p['name']+'-'+p['version'];assert re.fullmatch('[-+.A-Za-z0-9_]+',prefix) and p['source'].startswith('registry+')
 source=Path(p['manifest_path']).parent;notices=[]
 for f in sorted(source.rglob('*')):
  if f.is_symlink() or not f.is_file() or not re.fullmatch(r'(licen[sc]e|copying|copyright|notice|authors|patents)([-. _].*)?',f.name.lower()):continue
  dst='licenses/'+prefix+'/'+f.relative_to(source).as_posix();outfiles[dst]=f.read_bytes();notices.append(dst)
 if not notices:
  # Member crates sometimes ship their MIT notices only at the workspace root.
  repo=(p.get("repository") or "").rstrip("/")
  sibling=next((Path(q["manifest_path"]).parent for q in data["packages"] if (q.get("repository") or "").rstrip("/")==repo and q["name"] in ("diesel","whatsapp-rust")),None)
  if repo=="https://github.com/cel-rust/cel-rust":
   notice=root/"docs/cel-rust-LICENSE"
  elif sibling and repo in ("https://github.com/diesel-rs/diesel","https://github.com/oxidezap/whatsapp-rust"):
   notice=sibling/("LICENSE-MIT" if "diesel" in repo else "LICENSE")
  else:
   raise RuntimeError("Missing dependency notice for "+prefix)
  dst="licenses/"+prefix+"/LICENSE-MIT";outfiles[dst]=notice.read_bytes();notices.append(dst)
 assert notices,prefix;listing.append({'crate':p['name'],'version':p['version'],'license':p['license'] or p['license_file'],'notices':notices})
for n in ('LICENSE','apps/navi/ui/vendor/three-LICENSE','apps/navi/ui/vendor/xterm-LICENSE'):outfiles['project/'+n]=(root/n).read_bytes()
for n in ('cloudflared-LICENSE','agent-connector-LICENSE','anu-NOTICE'):
 outfiles['project/'+n]=(root/'docs'/n).read_bytes()
for n in ('react','react-dom','scheduler'):
 path=root/'web/node_modules'/n/'LICENSE'
 outfiles['web/'+n+'/LICENSE']=path.read_bytes()
outfiles['dependency-licenses.json']=(json.dumps(listing,indent=2)+'\n').encode()
outfiles['README.txt']=b'Locked Linux Rust packages, Navi, and bundled Three/xterm notices. Includes build-time packages. No model weights, OS/browser tooling or other applications are redistributed by this collection; no rights to those asserted.\n'
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED,compresslevel=9) as z:
 for n,v in sorted(outfiles.items()):z.writestr(n,v)
with zipfile.ZipFile(out) as z:assert z.testzip() is None
print(json.dumps({'crate_versions':len(listing),'notice_files':len(outfiles),'archive_bytes':out.stat().st_size}))
