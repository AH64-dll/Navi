# Anu Bot Desktop Sandbox (`docker/desktop-sandbox`)

Rootless container image bundling the Tier 2 Playwright `browser-driver` (`services/browser-driver`) with an on-demand (lazy) X11 + noVNC desktop stack for OS-level computer use and human-in-the-loop takeover.

## Design Highlights

- **Non-root by default (`anu`, UID 10001):** runs with `--cap-drop=ALL` and `--security-opt=no-new-privileges`.
- **Legacy Chromium lock cleanup:** `entrypoint.sh` removes stale `SingletonLock`, `SingletonSocket`, and `SingletonCookie` files from `/data/profile` on every boot before launching anything.
- **Headless-first, Lazy X11/noVNC:** boots only `browser-driver` in headless mode. `Xvfb`, `openbox`, `x11vnc`, and `websockify` (bound to `/tmp/novnc.sock`) are NOT started until `start-desktop.sh` is invoked, and are torn down cleanly by `stop-desktop.sh`.
- **Graceful 5s Shutdown:** `SIGTERM`/`SIGINT` calls `POST /shutdown` on `browser-driver` with a 5-second grace window so Blood Browser flushes profile cookies cleanly without corrupting locks.
- **Single Blood Browser, 1 Write + N Read Leases:** write leases share `/data/profile` exclusively; concurrent read leases run in isolated ephemeral contexts inside the same Blood Browser binary.

## Build

Run builds from the **repository root** (`/home/amrhares/Documents/anu-bot`):

### Rootless Podman

```bash
podman build \
  -f docker/desktop-sandbox/Containerfile \
  -t anu-desktop-sandbox:latest \
  .
```

### Docker

```bash
docker build \
  -f docker/desktop-sandbox/Containerfile \
  -t anu-desktop-sandbox:latest \
  .
```

## Run (Hardened Rootless)

Create a host directory for the persistent Blood Browser profile (and optional shared runtime socket directory):

```bash
mkdir -p ./anu-profile
```

### Rootless Podman

```bash
podman run --rm -d \
  --name anu-desktop-sandbox \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --memory=2g \
  --cpus=1.5 \
  --shm-size=512m \
  -p 127.0.0.1:9229:9229 \
  -e HOST=0.0.0.0 \
  -e PORT=9229 \
  -v "$(pwd)/anu-profile:/data/profile:Z,U" \
  anu-desktop-sandbox:latest
```

### Docker

```bash
docker run --rm -d \
  --name anu-desktop-sandbox \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --memory=2g \
  --cpus=1.5 \
  --shm-size=512m \
  -p 127.0.0.1:9229:9229 \
  -e HOST=0.0.0.0 \
  -e PORT=9229 \
  -v "$(pwd)/anu-profile:/data/profile" \
  anu-desktop-sandbox:latest
```

> Note: When publishing port `9229` to host loopback (`-p 127.0.0.1:9229:9229`), set `HOST=0.0.0.0` inside the container namespace so the container bridge forwards to it; on the host it remains bound strictly to `127.0.0.1`. Alternatively, mount a shared socket directory and set `BROWSER_DRIVER_SOCKET=/run/anu/driver.sock` to avoid TCP entirely.

## Usage

### Health Check

```bash
curl -s http://127.0.0.1:9229/health
```

### Lazy X11 / noVNC Takeover

```bash
# Start Xvfb (:99), openbox, x11vnc (localhost:5900), and websockify on /tmp/novnc.sock
podman exec anu-desktop-sandbox /usr/local/bin/start-desktop.sh

# Run OS-level desktop actions against DISPLAY=:99
podman exec anu-desktop-sandbox /usr/local/bin/desktop-action.sh screenshot /tmp/screen.png
podman exec anu-desktop-sandbox /usr/local/bin/desktop-action.sh click 640 400
podman exec anu-desktop-sandbox /usr/local/bin/desktop-action.sh type "hello world"
podman exec anu-desktop-sandbox /usr/local/bin/desktop-action.sh key "Return"

# Stop X11/noVNC when finished to reclaim memory
podman exec anu-desktop-sandbox /usr/local/bin/stop-desktop.sh
```

### Graceful Stop

```bash
podman stop --time 10 anu-desktop-sandbox
# or
docker stop --time 10 anu-desktop-sandbox
```
