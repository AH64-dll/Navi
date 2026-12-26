# Running the message relay

## Temporary invites

**Create Invite Code** launches an in-memory Agent Connector hub on a free loopback port. The temporary online option starts the bundled Cloudflare Quick Tunnel with that hub as its only origin. The host joins locally and shares one five-minute guest code. Each invitation gets its own room and listener. Unclaimed rooms shut down just after the code expires. The app supports eight simultaneous temporary hosts per profile.

Temporary host access lasts for the Connect process. Opening a new tab or restarting the guest can reuse the guest session while the host is running. Closing the tab does not stop the host. Revoke the connection to stop hosting, or stop the process with Ctrl+C when launched from the terminal.

Quick Tunnels depend on Cloudflare availability and network policy. There is no uptime guarantee. If creation fails, check that cloudflared is executable beside anu-bot. Check the network policy for Cloudflare Tunnel. Creating a code never silently switches to a different connection mode. The public test passed with two synthetic profiles on one machine. Newly registered tunnel names sometimes failed to resolve immediately. If the guest cannot reach the relay, allow time for DNS publication before accepting the invitation. If it was already accepted, keep both profiles open while they reconnect.

## Stable relay for a group administrator

Use a Linux server you control with a DNS name and an HTTPS reverse proxy that supports WebSocket upgrades. The example uses a host named relay.example.org. Replace that name everywhere. Run only the hub on this port.

```sh
umask 077
./bin/navid connect --data-dir "$HOME/.navi-relay" hub \
  --port 7338 --public-url https://relay.example.org
```

The hub listens on 127.0.0.1. Configure the reverse proxy to forward to the hub only. The following Caddy configuration supports both HTTP exchange and WebSocket traffic.

```caddyfile
relay.example.org {
    reverse_proxy 127.0.0.1:7338
}
```

Keep **7337**, the personal Connect interface, private. The public service should answer GET /health, POST /api/pair/exchange and authenticated /ws upgrades. Do not log authorization headers, request bodies or pairing codes. Use a trusted certificate. TLS terminates at the proxy, so choose a trusted administrator.

The administrator receives two distinct one-use codes on stdout, one for each participant. Deliver them over a private channel. Each client explicitly trusts the custom origin once per launch, for example in its normal launcher environment.

```sh
NAVI_RELAY_ORIGIN=https://relay.example.org ./bin/navid connect
```

Each person pastes their own code into **Join a friend**. Both clients make outbound connections. Use the same data directory and public hostname when restarting the hub to retain previously paired sessions. Each hub launch also issues a new pair of codes for a separate room. Keep the hub database private. Local revoke removes the local credentials. For a complete server-side reset of a dedicated installation, stop the hub, retire that private data directory and issue new invitations with a fresh directory.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Waiting for friend | Make sure the other profile has accepted and is running. A connection to the hub alone is insufficient. |
| Expired or already used | Request a fresh invitation. On a temporary host revoke the old entry first. |
| AI replies unavailable | Select a text API provider or Ollama. Check the primary and backup model settings. |
| Message has no automatic response | The recipient may be in manual mode, busy or rate-limited. Check their message history. Automatic answers never trigger another automatic answer. |
| Delivery unconfirmed | Check with the recipient before resending. There is no offline delivery queue for friends. |
| Custom origin rejected | Use the bare HTTPS origin, including any nonstandard port. Omit /ws, paths, credentials, query strings, fragments and trailing slash. Restart Connect with the matching NAVI_RELAY_ORIGIN. |
