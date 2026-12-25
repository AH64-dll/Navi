"""Bounded, read-only privacy inventory for the candidate ZIP, including nested ZIP and diff.
Never print credential literals, email addresses or matching lines. Heuristics are not proof of absence."""
import argparse, collections, hashlib, io, json, re, stat, sys, zipfile
from pathlib import Path, PurePosixPath
p=argparse.ArgumentParser(description=__doc__);p.add_argument('archive',type=Path);a=p.parse_args()
rules={
 'private-key-material': re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----'),
 'provider-token-pattern': re.compile(rb'(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{45,}|sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}|AIza[0-9A-Za-z_-]{32,}|xox[baprs]-[0-9a-zA-Z-]{24,})(?![\w-])'),
 'credentialed-url':re.compile(rb'https?://[A-Za-z0-9_.%+-]{1,80}:[^/@\s\x00]{8,80}@',re.I),
 'email-address':re.compile(rb"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{2,100}\.[A-Za-z]{2,30}\b")
}
dangerous={'cookies.sqlite','cert9.db','key4.db','logins.json','station.sqlite3','credentials.json','.netrc','.git-credentials','id_rsa','id_ed25519','thk_live_token.txt','.env'}
history_dirs={'.git','.ssh','.aws','.kube','.navi-workspaces','node_modules','target'}
scope=collections.Counter(); hits=collections.defaultdict(list); ambiguous=[]; budgets=[0,0]
def scan(z,prefix='',depth=0):
 if depth>2: raise SystemExit('archive depth rejected')
 infos=z.infolist();budgets[0]+=len(infos);assert budgets[0]<10000
 for ent in infos:
  rel=PurePosixPath(ent.filename);assert not rel.is_absolute() and '..' not in rel.parts and chr(92) not in ent.filename
  if ent.is_dir():continue
  budgets[1]+=ent.file_size;assert ent.file_size<200_000_000 and budgets[1]<1_000_000_000
  n=prefix+ent.filename; clean=re.sub(r'[^A-Za-z0-9_./!+ -]','?',n)[:400];lo=rel.name.lower();parts={x.lower() for x in rel.parts}
  if lo in dangerous or (lo.startswith('.env.') and lo not in {'.env.example','.env.sample'}) or parts.intersection(history_dirs):hits['account-profile-or-credential-file'].append(clean)
  if stat.S_ISLNK(ent.external_attr>>16):hits['unexpected-symlink'].append(clean);continue
  blob=z.read(ent);scope['entries_scanned']+=1
  if lo.endswith('.zip') and zipfile.is_zipfile(io.BytesIO(blob)):
   scope['nested_zips']+=1
   with zipfile.ZipFile(io.BytesIO(blob)) as nested:scan(nested,n+'!',depth+1)
   continue
  for kind,pattern in rules.items():
   m=pattern.search(blob)
   if m is None:continue
   if kind=='email-address':
    # Copyright/licensing and a public project's docs may legitimately credit authors.
    if ('licenses/' in n.lower() or 'license' in lo or 'copying' in lo or 'notice' in lo):zone='license'
    elif lo.endswith(('.png','.jpg','.gif','.woff','.ttf')) or blob.startswith(b'\x7fELF'):zone='binary'
    elif 'test' in n.lower():zone='test'
    else:zone='project_text'
    scope['email_bearing_'+zone+'_entries']+=1
    if zone not in {'license','binary'}: ambiguous.append(clean)
    continue
   hits[kind].append(clean)
with zipfile.ZipFile(a.archive) as z:scan(z)
print(json.dumps({'sha256':hashlib.file_digest(a.archive.open('rb'),'sha256').hexdigest(),'scope':dict(scope),'suspect_files_only_without_values':dict(hits),'email_bearing_nonlicense_text_paths_for_review':ambiguous,
 'interpretation':'Email matches may be official author credits, implementation syntax, or synthetic tests. Inspect affected artifact classes privately; do not treat public notices as user records. This is not proof of absence, credential validity or a security certification.'},indent=2))
if hits:sys.exit(1)
