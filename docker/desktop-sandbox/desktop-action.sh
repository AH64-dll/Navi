#!/usr/bin/env bash
# Lightweight OS computer-use helper (screenshot, click, type, key) targeting DISPLAY=:99.
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
DISPLAY_NUM="${DISPLAY#:}"
DISPLAY_NUM="${DISPLAY_NUM%%.*}"

usage() {
  cat <<'EOF'
Usage: desktop-action.sh <command> [args...]

Commands:
  screenshot [output_path]   Capture DISPLAY=:99 via scrot (base64 PNG to stdout if no path given)
  click <x> <y> [button]     Move pointer to (x, y) and click mouse button (default: 1)
  type <text...>             Type literal text into the focused X11 window
  key <combo>                Send key or combo via xdotool (e.g. Return, ctrl+l, Alt+F4)
EOF
}

require_x11() {
  if [[ ! -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ]]; then
    echo "Error: X11 display ${DISPLAY} is not active. Start it first with start-desktop.sh." >&2
    exit 1
  fi
}

is_nonneg_int() {
  [[ "$1" =~ ^[0-9]+$ ]]
}

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 2
fi

cmd="$1"
shift

case "${cmd}" in
  -h|--help)
    usage
    exit 0
    ;;

  screenshot)
    require_x11
    if [[ $# -ge 1 ]]; then
      output_path="$1"
      scrot --overwrite "${output_path}"
      echo "${output_path}"
    else
      tmp_file="$(mktemp /tmp/anu-shot-XXXXXX.png)"
      trap 'rm -f "${tmp_file}"' EXIT
      scrot --overwrite "${tmp_file}"
      base64 -w 0 "${tmp_file}"
      printf '\n'
    fi
    ;;

  click)
    require_x11
    if [[ $# -lt 2 ]]; then
      echo "Usage: desktop-action.sh click <x> <y> [button]" >&2
      exit 2
    fi
    x="$1"
    y="$2"
    button="${3:-1}"
    if ! is_nonneg_int "${x}" || ! is_nonneg_int "${y}" || ! [[ "${button}" =~ ^[1-9]$ ]]; then
      echo "Error: click requires non-negative integer coordinates x, y and button 1-9" >&2
      exit 2
    fi
    xdotool mousemove --sync "${x}" "${y}" click "${button}"
    ;;

  type)
    require_x11
    if [[ $# -lt 1 ]]; then
      echo "Usage: desktop-action.sh type <text...>" >&2
      exit 2
    fi
    text="$*"
    xdotool type --clearmodifiers --delay 20 -- "${text}"
    ;;

  key)
    require_x11
    if [[ $# -lt 1 ]]; then
      echo "Usage: desktop-action.sh key <combo>" >&2
      exit 2
    fi
    combo="$1"
    xdotool key --clearmodifiers -- "${combo}"
    ;;

  *)
    echo "Error: unknown command '${cmd}'" >&2
    usage >&2
    exit 2
    ;;
esac
