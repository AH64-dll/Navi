#!/usr/bin/env bash
# Lazily starts Xvfb, openbox, x11vnc, and websockify bound to /tmp/novnc.sock.
set -euo pipefail

DISPLAY_VAL="${DISPLAY:-:99}"
DISPLAY_NUM="${DISPLAY_VAL#:}"
DISPLAY_NUM="${DISPLAY_NUM%%.*}"
RESOLUTION="${DESKTOP_RESOLUTION:-1280x800x24}"
VNC_PORT="${VNC_PORT:-5900}"
WEBSOCKIFY_PORT="${WEBSOCKIFY_PORT:-6080}"
NOVNC_SOCKET="${NOVNC_SOCKET:-/tmp/novnc.sock}"
NOVNC_WEB="${NOVNC_WEB:-/usr/share/novnc}"
STATE_DIR="${DESKTOP_STATE_DIR:-/tmp/anu-desktop}"

mkdir -p "${STATE_DIR}"

is_pid_running() {
  local pid_file="$1"
  if [[ -f "${pid_file}" ]]; then
    local pid
    pid="$(cat "${pid_file}" 2>/dev/null || true)"
    if [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

wait_for_path() {
  local target="$1"
  local attempts=50
  while [[ "${attempts}" -gt 0 ]]; do
    if [[ -S "${target}" ]]; then
      return 0
    fi
    sleep 0.1
    attempts=$((attempts - 1))
  done
  return 1
}

# 1. Xvfb
if ! is_pid_running "${STATE_DIR}/xvfb.pid"; then
  Xvfb "${DISPLAY_VAL}" -screen 0 "${RESOLUTION}" -nolisten tcp -ac >"${STATE_DIR}/xvfb.log" 2>&1 &
  echo $! >"${STATE_DIR}/xvfb.pid"
  if ! wait_for_path "/tmp/.X11-unix/X${DISPLAY_NUM}"; then
    echo "[start-desktop] Xvfb failed to create /tmp/.X11-unix/X${DISPLAY_NUM}" >&2
    exit 1
  fi
fi

# 2. Openbox window manager
if ! is_pid_running "${STATE_DIR}/openbox.pid"; then
  DISPLAY="${DISPLAY_VAL}" openbox >"${STATE_DIR}/openbox.log" 2>&1 &
  echo $! >"${STATE_DIR}/openbox.pid"
fi

# 3. x11vnc (localhost-only, never bound to 0.0.0.0)
if ! is_pid_running "${STATE_DIR}/x11vnc.pid"; then
  x11vnc \
    -display "${DISPLAY_VAL}" \
    -localhost \
    -rfbport "${VNC_PORT}" \
    -forever \
    -shared \
    -nopw \
    -noxdamage \
    -quiet >"${STATE_DIR}/x11vnc.log" 2>&1 &
  echo $! >"${STATE_DIR}/x11vnc.pid"
  sleep 0.3
fi

# 4. websockify exposed on Unix domain socket /tmp/novnc.sock
if ! is_pid_running "${STATE_DIR}/websockify.pid"; then
  rm -f "${NOVNC_SOCKET}"
  WEB_ARGS=()
  if [[ -d "${NOVNC_WEB}" ]]; then
    WEB_ARGS=(--web "${NOVNC_WEB}")
  fi

  SOCK_MODE="${NOVNC_SOCKET_MODE:-0600}"
  if websockify --help 2>&1 | grep -q -- '--unix-listen'; then
    websockify "${WEB_ARGS[@]}" --unix-listen "${NOVNC_SOCKET}" --unix-listen-mode "${SOCK_MODE}" "127.0.0.1:${VNC_PORT}" \
      >"${STATE_DIR}/websockify.log" 2>&1 &
    echo $! >"${STATE_DIR}/websockify.pid"
  else
    # Debian Bookworm ships websockify 0.10 (prior to --unix-listen); bridge loopback to Unix socket via socat.
    websockify "${WEB_ARGS[@]}" "127.0.0.1:${WEBSOCKIFY_PORT}" "127.0.0.1:${VNC_PORT}" \
      >"${STATE_DIR}/websockify.log" 2>&1 &
    echo $! >"${STATE_DIR}/websockify.pid"

    socat "UNIX-LISTEN:${NOVNC_SOCKET},fork,mode=${SOCK_MODE#0}" "TCP:127.0.0.1:${WEBSOCKIFY_PORT}" \
      >"${STATE_DIR}/socat.log" 2>&1 &
    echo $! >"${STATE_DIR}/socat.pid"
  fi

  if ! wait_for_path "${NOVNC_SOCKET}"; then
    echo "[start-desktop] failed to create noVNC socket at ${NOVNC_SOCKET}" >&2
    exit 1
  fi
fi

echo "{\"ok\":true,\"display\":\"${DISPLAY_VAL}\",\"novnc_socket\":\"${NOVNC_SOCKET}\"}"
