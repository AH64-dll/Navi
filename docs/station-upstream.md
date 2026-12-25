# Navi Station • Linux candidate

Navi is a Rust-powered station for working with an explicitly chosen local workspace. The primary product lives in `apps/navi`, not the historical Pi packages. **Start with the workspace chooser. A named browser profile alone is not an operating-system sandbox.** This candidate hasn't passed a full live Linux desktop run yet.

## If you downloaded the prebuilt

1. Extract the archive into a folder that will stay in place. The launcher references the station assets there.
2. From the extracted folder run `bash install-navi.sh`. It installs the prebuilt binary, launcher and integration files for your user. It doesn't need Cargo, enable a service, or download the optional sandbox package. It does not sign in to any provider.
3. Open **Navi Station** from your app menu, or run `~/.local/bin/navi-station`. Choose **Sandbox** or **This PC** explicitly. If the optional sandbox package is missing, choose **Download and continue** or **Not now**. Declining creates no sandbox profile and does not prevent This PC use. A boundary verification failure never switches you to This PC.
4. For a read-only CLI smoke test without a GUI or accounts, run `./bin/navid --version` and `./bin/navid runtime status`. The latter is a component inventory, **not** a live desktop test.

**Linux desktop prerequisites:** an active Linux graphical login, Python 3, Gtk 3 with PyGObject; the full personal station also needs WebKit2GTK 4.1 introspection, tmux and a systemd user session. Sandbox needs a supported unprivileged Bubblewrap configuration and a real Firefox/Firefox ESR for the browser test. Use your distribution's official packages; do not weaken host security to make a test pass. Windows is a later target: this Linux binary will not run natively on Windows.

[Workspace modes and limitations](../apps/navi/docs/linux-workspaces.md) · [Agent links](../apps/navi/docs/agent-links.md) · [Independent Linux qualification](../scripts/qa-navi/README.md)

## If you cloned the source

```sh
cargo build --release --locked --workspace
./target/release/navid --version
cargo test --locked --workspace --no-fail-fast
python3 apps/navi/scripts/install.py --binary "$PWD/target/release/navid" --no-start
```

Use a current Rust toolchain with edition 2024 support, a C compiler/linker, and a normal Linux user account. The cloud build used Rust 1.100.1. The pinned JavaScript build tools are needed **only to rebuild UI/extension assets**; the bundles are checked in:

```sh
npm ci --prefix apps/navi --workspaces=false --ignore-scripts --no-audit --no-fund
node apps/navi/scripts/bundle.mjs
git diff --exit-code -- apps/navi/browser apps/navi/ui/scene.bundle.js
```

The inherited Pi npm monorepo, model-catalog publisher and Mac nightly are not the Navi Linux build. Don't follow upstream Pi installers to install Navi. Prior upstream README and context: [historical Pi README](../README-legacy-pi.md). Licensing: [MIT](../LICENSE); the prebuilt distribution includes third-party notices.
