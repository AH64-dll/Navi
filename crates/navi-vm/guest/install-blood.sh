#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -m) == x86_64 ]] || { echo "requires Linux x86-64" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
curl --proto '=https' --proto-redir '=https' --retry 3 --max-time 240 -fsSL \
  https://github.com/context-dot-dev/blood-browser/releases/download/v0.1.3/blood-browser-linux-x64.gz \
  -o "$tmp/browser.gz"
echo "529a9ea965764f1f831ec84805113e5ce997ecac47ab998f9c31becab0f0b25f  $tmp/browser.gz" | sha256sum -c -
gzip -dc "$tmp/browser.gz" > "$tmp/blood-browser"
dest="${1:?destination required}"
if (( EUID == 0 )); then
  install -o root -g root -m 0755 "$tmp/blood-browser" "$dest"
else
  install -m 0755 "$tmp/blood-browser" "$dest"
fi
