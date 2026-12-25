# Private Linux workspaces

Choose **Sandbox** for a separate, named station; choose **This PC** only for operations on your own computer. Declining the optional download does not fetch packages, create a profile, or start a personal station. A failed Sandbox startup never switches to This PC.

## Start and stop

After installing Navi, the Linux helper lives in the checkout at `apps/navi/scripts/workspace.py`. Use `python3` to run it. With no daemon running, `probe` and `status NAME` are read-only. The examples use a profile called `work`.

    python3 apps/navi/scripts/workspace.py probe
    python3 apps/navi/scripts/workspace.py setup --yes
    python3 apps/navi/scripts/workspace.py sandbox work
    python3 apps/navi/scripts/workspace.py status work
    python3 apps/navi/scripts/workspace.py practice work
    python3 apps/navi/scripts/workspace.py stop work

Only `setup --yes` can ask the distribution package manager to install bubblewrap. You see the normal OS authentication prompt, not a Navi password form. The candidate supports OS package installation via pkexec + apt or pacman; package manager licenses, dependencies and OS permissions still apply. If bubblewrap is installed but the kernel disallows user/network namespaces, installation will not help. For development, `NAVI_TEST_BINARY` can point to an absolute, built `navid` binary.

The guest has private user, mount, PID, network, IPC and UTS namespaces. It has minimal devices and read-only system programs. The owner keeps named, persistent home, station and Firefox directories inside `~/.navi-workspaces/NAME`; the scoped Unix socket is in a separate owner-only runtime directory. The Rust station does not mount any Firefox profile. The offline Settings guest mounts only its dummy profile, not the station or the attended-browser profile. Stop closes this station, not another profile; it doesn't wipe saved state. Profiles are not encrypted and don't protect against root or malicious programs running as the same real user. Station RPC is deliberately limited to scoped status, notes, window state and stop. Personal terminal, general-purpose agents, arbitrary commands, apps, providers and the desktop do not automatically work here.

## Optional manual online sign-in (candidate; native desktop validation required)

To browse, use a **native** Firefox / Firefox ESR package and a nested Xephyr display on local X11 or XWayland. This is not suitable for a genuinely headless computer. Sandboxed distro wrappers (Snap/Flatpak) and Wayland-only displays without XWayland are not supported. The optional command `setup --browser --yes` can install Firefox and Xephyr via supported package managers. The packages are never fetched when you decline. The browser does **not** run with a shared host network or display and there is no fallback to a personal browser.

First start the named station. Choose the public HTTPS domains you intend to visit. Example **syntax** (no example account or provider is configured):

    python3 apps/navi/scripts/workspace.py browser work --allow-https example.com --allow-https login.example.com --yes

The first host opens in a new private Firefox window. With optional `--events`, the helper emits an `opened` JSON event only when a newly mapped window is present on its dedicated display. It checks geometry only, never the title or page. The final JSON reports that the window closed, not that a login succeeded. Sign in **yourself**, as you would in Firefox. Firefox exclusively owns the new profile's cookies; this private mode disables browser-account sync and saving new passwords. Navi does not import, inspect, sign into, or sync your personal accounts. Do not type credentials into the terminal or Navi. Browser state persists only under that workspace's separate manual profile. No remote-debugging/agent channel is opened for this window.

A grant is bound to the running station instance. It ends on window close, if that station stops or is replaced, or after 30 minutes. To persist the latest browser state, close Firefox normally rather than force-stopping it. Up to eight named hosts are pinned on startup to public IPv4 address(es) on port 443. A private TLS tunnel relays encrypted bytes without terminating TLS, seeing passwords, or reading cookies. All other requests, raw HTTP, UDP, other ports, and private-address resolutions are refused. This is a TCP peer/IP restriction, **not strict per-origin enforcement**: websites can share an address (for example, CDNs), and an approved service may relay other content. Firefox, not the grant broker, checks the TLS certificate. Pick only services you trust. SSO, CDNs or MFA may require additional domains; close the window, review, and grant them explicitly. If sign-in fails, do not broaden grants automatically or fall back to the personal profile. No live account has been used as a test.

## Validation

Run `test_workspace.py` and `test_workspace_online_policy.py` to check local contracts. The optional positive integration gate, `test_workspace_real.py`, requires a namespace-capable Linux kernel, a built Navi binary and native Firefox. It opens a tiny fixture on private loopback, clicks Settings through Firefox, reads the resulting heading, restarts and checks whether a fictional browser cookie persists in profile A but is absent in profile B. It checks station state independently. Exit 77 means **not run**, not success. It does not test a real account or prove voice-to-click performance. Cloud containers that reject user/network namespaces are expected to stop before creating a profile.
