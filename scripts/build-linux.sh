#!/bin/sh
# Use checked-in production assets. Rebuild them before this step if they change.
set -eu
cd "$(dirname "$0")/.."
[ "$#" -eq 0 ] || [ "$1" = "--with-tunnel" ] || { echo "Usage: $0 [--with-tunnel]" >&2; exit 2; }
cargo build --profile dist --locked -p navid -p anu-bot -p navi-vm
target="${CARGO_TARGET_DIR:-target}/dist"
mkdir -p "$target/navi-vm-python"
cp crates/navi-vm/python/*.py "$target/navi-vm-python/"
mkdir -p "$target/navi-vm-python/guest"
cp crates/navi-vm/guest/* "$target/navi-vm-python/guest/"
if [ "${1:-}" = "--with-tunnel" ]; then
    [ "$(uname -sm)" = "Linux x86_64" ] || { echo "The pinned tunnel helper requires Linux x86_64" >&2; exit 1; }
    helper=$(mktemp "$target/.tunnel.XXXXXX")
    curl -fSL --proto '=https' --proto-redir '=https' \
        https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-linux-amd64 \
        -o "$helper"
    echo "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2  $helper" | sha256sum -c -
    chmod 755 "$helper"
    mv "$helper" "$target/cloudflared"
fi
"$target/navid" --version
"$target/navid" connect --version
