#!/usr/bin/env bash
# Rootless sandbox entrypoint: scrubs stale Chromium locks, runs browser-driver headless,
# keeps X11/noVNC lazy (not started at boot), and shuts down cleanly on SIGTERM/SIGINT.
set -euo pipefail

PROFILE_DIR="${BROWSER_PROFILE_DIR:-/data/profile}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-9229}"
DRIVER_SOCKET="${BROWSER_DRIVER_SOCKET:-}"
export BROWSER_HEADLESS="${BROWSER_HEADLESS:-true}"
export BROWSER_PROFILE_DIR="${PROFILE_DIR}"

DRIVER_PID=""
SHUTTING_DOWN=0

scrub_chromium_locks() {
  mkdir -p "${PROFILE_DIR}"
  local lock_file
  for lock_file in SingletonLock SingletonSocket SingletonCookie; do
    rm -f "${PROFILE_DIR}/${lock_file}"
  done
  # Also remove any stale Singleton* locks in nested profile subdirectories.
  find "${PROFILE_DIR}" -maxdepth 3 \( -name "SingletonLock" -o -name "SingletonSocket" -o -name "SingletonCookie" \) -delete 2>/dev/null || true
}

# shellcheck disable=SC2329 # Invoked indirectly from SIGTERM/SIGINT trap.
request_driver_shutdown() {
  local auth_args=()
  if [[ -n "${BROWSER_DRIVER_TOKEN:-}" ]]; then
    auth_args=(-H "Authorization: Bearer ${BROWSER_DRIVER_TOKEN}")
  fi
  if [[ -n "${DRIVER_SOCKET}" && -S "${DRIVER_SOCKET}" ]]; then
    curl -fsS --max-time 5 --unix-socket "${DRIVER_SOCKET}" "${auth_args[@]}" -X POST http://localhost/shutdown >/dev/null 2>&1 || true
  else
    local shutdown_host="${HOST}"
    if [[ "${shutdown_host}" == "0.0.0.0" || "${shutdown_host}" == "::" ]]; then
      shutdown_host="127.0.0.1"
    fi
    curl -fsS --max-time 5 "${auth_args[@]}" -X POST "http://${shutdown_host}:${PORT}/shutdown" >/dev/null 2>&1 || true
  fi
}

# shellcheck disable=SC2329 # Registered via trap below.
graceful_shutdown() {
  if [[ "${SHUTTING_DOWN}" -eq 1 ]]; then
    return
  fi
  SHUTTING_DOWN=1

  echo "[entrypoint] signal received, initiating graceful browser-driver shutdown (5s grace)..." >&2

  if [[ -n "${DRIVER_PID}" ]] && kill -0 "${DRIVER_PID}" 2>/dev/null; then
    request_driver_shutdown

    # Wait up to 5 seconds for browser-driver + Blood Browser to flush cookies and exit cleanly.
    local waited=0
    while kill -0 "${DRIVER_PID}" 2>/dev/null && [[ "${waited}" -lt 50 ]]; do
      sleep 0.1
      waited=$((waited + 1))
    done

    if kill -0 "${DRIVER_PID}" 2>/dev/null; then
      echo "[entrypoint] browser-driver still running after /shutdown, sending SIGTERM..." >&2
      kill -TERM "${DRIVER_PID}" 2>/dev/null || true
      sleep 1
    fi

    if kill -0 "${DRIVER_PID}" 2>/dev/null; then
      echo "[entrypoint] browser-driver exceeded grace window, sending SIGKILL..." >&2
      kill -KILL "${DRIVER_PID}" 2>/dev/null || true
    fi
  fi

  # Tear down lazy desktop stack if it was started via start-desktop.sh.
  if [[ -x /usr/local/bin/stop-desktop.sh ]]; then
    /usr/local/bin/stop-desktop.sh >/dev/null 2>&1 || true
  fi

  wait "${DRIVER_PID}" 2>/dev/null || true
  exit 0
}

trap graceful_shutdown SIGTERM SIGINT

# 1. Lock Scrubber: always clean stale Chromium profile locks before starting anything.
scrub_chromium_locks
echo "[entrypoint] scrubbed Chromium locks in ${PROFILE_DIR}" >&2

# 2. Start browser-driver in headless mode by default (X11/noVNC remain lazy/off).
node /app/browser-driver/dist/index.js &
DRIVER_PID=$!

# Keep waiting even if wait is interrupted by trapped signals.
while kill -0 "${DRIVER_PID}" 2>/dev/null; do
  wait "${DRIVER_PID}" || true
done

exit_code=0
wait "${DRIVER_PID}" || exit_code=$?
exit "${exit_code}"
