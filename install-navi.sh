#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -x bin/navid ] && [ -x bin/anu-bot ]; then
    set -- --binary "$PWD/bin/navid" --companion "$PWD/bin/anu-bot"
    if [ -x bin/navi-vm ]; then set -- "$@" --vm "$PWD/bin/navi-vm"; fi
    if [ -x bin/cloudflared ]; then set -- "$@" --tunnel "$PWD/bin/cloudflared"; fi
else
    set --
fi
installer=apps/navi/scripts/install.py
if [ -f "source/$installer" ]; then
    [ -x bin/navid ] && [ -x bin/anu-bot ] && [ -x bin/navi-vm ] || {
        echo "Incomplete Linux bundle. Extract it with executable permissions." >&2
        exit 1
    }
    installer="source/$installer"
fi
exec python3 -B "$installer" --no-start "$@"
