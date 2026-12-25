#!/usr/bin/env bash
# Cleanly stops the lazy X11/noVNC stack started by start-desktop.sh.
set -euo pipefail

NOVNC_SOCKET="${NOVNC_SOCKET:-/tmp/novnc.sock}"
STATE_DIR="${DESKTOP_STATE_DIR:-/tmp/anu-desktop}"

stop_pid_file() {
  local name="$1"
  local pid_file="${STATE_DIR}/${name}.pid"
  if [[ ! -f "${pid_file}" ]]; then
    return
  fi

  local pid
  pid="$(cat "${pid_file}" 2>/dev/null || true)"
  rm -f "${pid_file}"

  if [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null; then
    kill -TERM "${pid}" 2>/dev/null || true
    local waited=0
    while kill -0 "${pid}" 2>/dev/null && [[ "${waited}" -lt 20 ]]; do
      sleep 0.1
      waited=$((waited + 1))
    done
    if kill -0 "${pid}" 2>/dev/null; then
      kill -KILL "${pid}" 2>/dev/null || true
    fi
  fi
}

stop_pid_file socat
stop_pid_file websockify
stop_pid_file x11vnc
stop_pid_file openbox
stop_pid_file xvfb

rm -f "${NOVNC_SOCKET}"

echo "{\"ok\":true,\"stopped\":true}"
