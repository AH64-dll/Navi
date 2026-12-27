# Verification of the merged Linux build

**Result.** Two separate Navi profiles exchanged messages through a local relay and through a local HTTPS and secure WebSocket proxy. Both clients reconnected automatically after restarting the guest and after abruptly stopping and restarting the relay. Two synthetic profiles on the same Fedora machine also exchanged messages through a public Cloudflare Quick Tunnel. Independent Internet connections remain unverified.

The binaries were rebuilt from the merged workspace using the locked dependency graph on Debian 13 x86-64, Rust 1.101.0 and Node 24.22.3. The Linux archive targets glibc 2.39 or newer and includes the source, an executable manifest in BUILD.json and per-file SHA-256 checksums. The original uploaded executable was excluded.

## Checks performed

| Area | Result | What was exercised |
| --- | --- | --- |
| Rust workspace | 746 passed, 0 failed, 0 ignored | All 18 workspace members, including the timing fixture. The two-profile connection regression also passed 12 consecutive reruns. |
| Connect web app | Passed | TypeScript and production bundle, headless Chromium at widths of 1280 and 390 pixels, two real Connect processes and separate temporary profiles. |
| Conversation | Passed | Invite from chat, paste and confirm, presence, review a natural-language draft, send, receive, pause, resume and revoke. A local synthetic model received exactly one text request with no tools. Pairing and draft preparation invoked no model. |
| Pairing and messaging | Passed | One-use invitations, rejected replay, matching display names, over eight manual messages and prevention of automatic reply loops. |
| Self-hosted relay | Passed on loopback | Independent hub and clients, verified temporary certificate, HTTPS exchange and WSS delivery in both directions across guest and relay restarts. |
| Temporary relay lifecycle | Passed with a simulated helper | Failure before registration left no friend. Registration created a guest code. The real relay exchanged the guest token, returned 404 for the personal bootstrap route and shut down on revoke. |
| Browser and Station | Passed within test scope | All 10 Node driver tests, 32 extension actions with an emulated browser port, stale and detached targets, Station controls, dedicated test daemon and public CLI over local IPC. |
| CLI and install | Passed | Ten CLI and MCP checks, a fresh home directory containing spaces, shortcut creation and no automatic startup. |
| Rust worker | Passed with a local provider | Incremental output, cancellation during generation, malformed and truncated streams, refusal of unexpected tool calls and no false completion. |
| Sandbox | Safe refusal verified | The host rejected the Bubblewrap UID map as read-only. Navi refused sandbox work without running it in a personal profile. A successful sandboxed Firefox session remains unverified. |

## Relay startup regression

An early archive test exposed a race when eight SQLite connections enabled write-ahead logging on the same new database. The test also treated a database diagnostic as a private invite. The relay now enables write-ahead logging once before starting its connection pool and sends diagnostics to standard error. The test verifies both invitation labels and the database mode. A separate cold-start check created 40 databases and verified 80 invitations without a lock error. The optimized build passed 12 consecutive TLS runs that each restarted the guest and then the relay.

## Performance

The optimized worker was launched as a fresh process 30 times after two warmups. A synthetic local provider deliberately held the last event for 60 ms.

| Measurement | Median | 95th percentile |
| --- | ---: | ---: |
| First visible text | 4.41 ms | 7.95 ms |
| Full response | 65.41 ms | 67.66 ms |

A separate Rust reader test received two synthetic chunks 20 ms apart. The median time to the first text was 13 microseconds when reading incrementally and 20.243 ms when waiting for the end of the stream. These tests demonstrate that output can appear before completion. They do not establish an overall speedup against either original project, predict Internet latency or measure a live model.

## Limits and follow-up

- The December 26 public check used Blood Browser at widths 1280 and 390, a source build and system cloudflared 2026.10.3. The relay rejected an unauthenticated WebSocket upgrade with HTTP 401. Two disposable profiles paired, reviewed a draft, exchanged a synthetic message and reply, paused, resumed and revoked. The only model request went to a local fixture.
- On Fedora 44, native Bubblewrap qualification (`workspace-contract.py --qualify-native`) and sandboxed Firefox (`test_workspace_real.py`) both passed, verifying cookie persistence across restart and separation between two distinct temporary profiles. Full-bundle in-place installation and upgrade (`release-install.py --full`) also passed.
- Earlier attempts encountered DNS failures immediately after registration and one failure to come online after pairing. The online test waits for DNS and checks the WebSocket route before using the invite. A passing run does not establish service availability or qualify the packaged helper version.
- A live two-network acceptance check needs two machines on different networks. Follow [the invitation steps](../README.md#connect-two-bots), send a harmless message in each direction, restart the guest while the host remains running, verify reconnection and revoke. The optional online test below uses two profiles on one machine and requires a network that allows the Quick Tunnel service.
- No live model subscriptions, private browser accounts, Telegram or WhatsApp accounts were connected. Microphone, interactive GTK desktop operation, a full native Firefox sandbox and other operating systems were outside the successful run. Use [Station's qualification guide](../scripts/qa-navi/README.md) for the native checks.
- The relay provides transport encryption online. Relay operators can read the contents. See [relay operation](RELAY.md) before exchanging private information.

## Run the checks again

Use the project root. Install the [build prerequisites](../README.md#build-from-source), Node 24, Python 3, OpenSSL, tmux and Python Playwright with Chromium. Python Playwright can use a system Chromium on PATH or its own installed Chromium. These commands use the default Cargo target directory.

```sh
for dir in apps/navi services/browser-driver web
do
    npm ci --prefix "$dir" --ignore-scripts --no-audit --no-fund
done
node apps/navi/scripts/bundle.mjs
npm --prefix web run typecheck
npm --prefix web run build
npm --prefix services/browser-driver run build
npm --prefix services/browser-driver test
cargo test --workspace --locked --no-fail-fast -- --include-ignored
sh scripts/build-linux.sh
sh scripts/qa-navi/verify-merged.sh dist
python3 -B scripts/qa-navi/friends.py target/dist/navid
python3 -B scripts/qa-navi/worker-timing.py target/dist/navid
```

From the extracted binary archive, the following checks need no Rust or Node build.

```sh
sha256sum --quiet -c SHA256SUMS
./bin/navid --version
./bin/navid connect --version
python3 -B scripts/qa-navi/invite-lifecycle.py ./bin/navid
python3 -B scripts/qa-navi/relay-startup.py ./bin/navid
python3 -B scripts/qa-navi/secure-relay.py ./bin/navid
python3 -B scripts/qa-navi/friends.py ./bin/navid
```

To intentionally create a public temporary test relay using the packaged helper and synthetic profiles, run `python3 -B scripts/qa-navi/friends.py ./bin/navid --online`. For a source build, build with `--with-tunnel` and use `target/dist/navid` instead.

## Fedora Station follow-up, December 27, 2026

The installed 0.2.0 daemon from 4041fc7 answered a local ping with its systemd
main PID. Station restarted once for the upgrade. The terminal and OpenCode
services kept their original PIDs. The backup database passed SQLite quick_check.

The private GTK/WebKit workflow used the installed binary, matching UI files,
a disposable home, Xvfb and a loopback assistant. All 19 steps passed, including
cancellation, terminal input, settings persistence, native model selection and
renderer fallback. The cancellation fixture observed the client closing the
pending HTTP connection. The earlier fixture launched a shell too quickly to
exercise cancellation reliably. Shell launch is tested separately.

The saved 1440×920, 1280×720 and 960×640 layout reports passed the layout
assertions on replay after the test runner was interrupted. These checks cover
software rendering on one Fedora host. The T3 OS hourly pilot remains incomplete
after a storage error, as recorded in [T3 OS](T3OS.md).
