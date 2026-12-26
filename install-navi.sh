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
exec python3 -B apps/navi/scripts/install.py --no-start "$@"
