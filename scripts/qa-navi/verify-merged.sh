#!/bin/sh
# Reproducible offline runtime checks after installing the locked build dependencies.
set -eu
cd "$(dirname "$0")/../.."
profile=${1:-debug}
exe="${CARGO_TARGET_DIR:-target}/$profile/navid"
test -x "$exe"
"$exe" --version
"$exe" runtime status
"$exe" skills
"$exe" connect --version
if NAVI_ISOLATED=1 "$exe" connect --version; then
    echo "An isolated command launched the personal companion" >&2
    exit 1
fi
qa=scripts/qa-navi
python3 -B "$qa/cli-contract.py" "$exe"
python3 -B "$qa/workspace-contract.py" . "$exe"
python3 -B "$qa/release-install.py" . "$exe"
python3 -B "$qa/stream-release.py" "$exe"
python3 -B "$qa/stream-failure.py" "$exe"
python3 -B "$qa/secure-relay.py" "$exe"
python3 -B "$qa/relay-startup.py" "$exe"
python3 -B "$qa/invite-lifecycle.py" "$exe"
node "$qa/browser-loop.mjs" . 32 --edges
node apps/navi/scripts/test_station_controls.cjs
if command -v tmux >/dev/null; then
    python3 -B "$qa/local-station.py" "$exe" .
else
    echo "Skipped isolated station socket test because tmux is unavailable"
fi
