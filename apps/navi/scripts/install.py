#!/usr/bin/python3
"""Install this user's station, launcher, native host, and user service."""
import json
import argparse
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DATA = Path.home() / ".local/share/navi"


def put_file(path, emit, mode):
    """Write through a fresh owner-only same-directory temporary file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            emit(out)
            out.flush()
            os.fchmod(out.fileno(), mode)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write(path, text, executable=False):
    put_file(path, lambda out: out.write(text.encode("utf-8")), 0o755 if executable else 0o644)


def install_executable(source, path):
    def emit(out):
        with source.open("rb") as original:
            shutil.copyfileobj(original, out)
    put_file(path, emit, 0o755)


def desktop_exec(path):
    """One literal executable token: argv escaping, then Desktop Entry escaping."""
    text = str(path)
    if not text or any(ord(c) < 32 for c in text):
        raise ValueError("Invalid desktop executable path")
    slash = chr(92)
    token = '"' + "".join(slash + c if c in (slash, '"', '$', chr(96)) else c for c in text) + '"'
    return token.replace(slash, slash + slash).replace("%", "%%")


def opencode_unit(opencode, path):
    """The one OpenCode server on this machine. Navi's gateway and the DSH stack's bridge
    both start this unit instead of a server of their own, and it restarts itself.

    An open `opencode` terminal starts the same server when the port is empty, and a second
    `serve --service` exits at once, so with Restart=always this unit would retry forever
    while a terminal's server is running. The condition makes it step aside instead."""
    return (
        "[Unit]\nDescription=OpenCode server shared by Navi and the DSH stack\n"
        "After=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=0\n\n"
        f"[Service]\nType=simple\nWorkingDirectory=%h\nEnvironment={unit_value('PATH='+path)}\n"
        "ExecCondition=/usr/bin/bash -c '! (exec 3<>/dev/tcp/127.0.0.1/49374) 2>/dev/null'\n"
        f"ExecStart={unit_value(opencode)} serve --service --hostname 127.0.0.1 --port 49374\n"
        "Restart=always\nRestartSec=2\nKillMode=control-group\n\n"
        "[Install]\nWantedBy=default.target\n"
    )



def unit_value(value):
    """One systemd argument/assignment value, including spaced install paths."""
    import re
    value = str(value)
    if not value or any(ord(c) < 32 for c in value):
        raise ValueError("Invalid systemd path or environment value")
    if re.fullmatch(r"[A-Za-z0-9_./:=+-]+", value):
        return value
    slash = chr(92)
    return '"' + value.replace(slash, slash+slash).replace('"', slash+'"').replace('%', '%%') + '"'


def terminals_unit(tmux, data):
    # -D keeps tmux in the foreground. Only this separate service owns the
    # server and its harness panes; restarting the station does not kill them.
    command = " ".join(unit_value(v) for v in (tmux,"-D","-f",data/"tmux.conf","-S",data/"terminals.sock"))
    return ("[Unit]\nDescription=Navi private terminal server\n"
            "[Service]\nType=exec\n" + f"ExecStart={command}\nRestart=on-failure\n")


def station_unit(root, binary, user_default, with_opencode=False):
    # Do not pull in a missing optional agent or treat a missing tmux unit as healthy.
    optional = " navi-opencode.service" if with_opencode else ""
    return ("[Unit]\nDescription=Navi orchestration station\n"
            f"After=graphical-session.target navi-terminals.service{optional}\n"
            "Requires=navi-terminals.service\n"
            + ("Wants=navi-opencode.service\n" if with_opencode else "") +
            "\n[Service]\nType=simple\n"
            f"Environment={unit_value('NAVI_APP_DIR='+str(root))}\n"
            "Environment=NAVI_MANAGED_TERMINALS=1\n"
            "Environment=NAVI_SYSTEM_PATH=/usr/local/bin:/usr/bin:/bin\n"
            f"Environment={unit_value('NAVI_USER_PATH_DEFAULT='+user_default)}\n"
            "EnvironmentFile=-%h/.config/navi/runtime.env\n"
            f"ExecStart={unit_value(binary)} serve\nRestart=on-failure\nRestartSec=2\n"
            "KillMode=control-group\n\n[Install]\nWantedBy=default.target\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-start", action="store_true", help="Compatibility flag: installing never starts a workspace")
    parser.add_argument("--binary", type=Path, help="Install this prebuilt Linux navid instead of rebuilding with Cargo")
    parser.add_argument("--vm", type=Path, help="Install matching navi-vm and control files")
    parser.add_argument("--companion", type=Path, help="Install a matching prebuilt anu-bot")
    parser.add_argument("--tunnel", type=Path, help="Install the matching cloudflared for temporary online relays")
    args = parser.parse_args()
    for extra in (args.companion, args.tunnel, args.vm):
        if extra and not (extra.is_file() and os.access(extra, os.X_OK)):
            parser.error(f"Expected an executable file at {extra}")
    binary = DATA / "bin/navid"
    if args.binary is None:
        # A source build cannot reuse another local user's predictable /tmp
        # tree. By default Cargo builds in a fresh owner-only staging directory.
        with tempfile.TemporaryDirectory(prefix="navi-install-build-") as temporary:
            target = Path(os.environ["CARGO_TARGET_DIR"]).absolute() if os.environ.get("CARGO_TARGET_DIR") else Path(temporary)
            subprocess.run(
                ["cargo", "build", "--release", "--locked", "-p", "navid", "-p", "anu-bot", "-p", "navi-vm", "--manifest-path",
                 str(ROOT.parents[1] / "Cargo.toml"), "--target-dir", str(target)],
                check=True,
            )
            install_executable(target / "release/navid", binary)
            install_executable(target / "release/navi-vm", binary.with_name("navi-vm"))
            install_executable(target / "release/anu-bot", binary.with_name("anu-bot"))
    else:
        source = args.binary.resolve()
        if not source.is_file() or not os.access(source, os.X_OK):
            parser.error("--binary must point to an executable navid from your release")
        install_executable(source, binary)
    if args.vm:
        install_executable(args.vm.resolve(), binary.with_name("navi-vm"))
    if args.vm or args.binary is None:
        vm_python = (
            args.vm.resolve().parent / "navi-vm-python"
            if args.vm and (args.vm.resolve().parent / "navi-vm-python").is_dir()
            else ROOT.parents[1] / "crates/navi-vm/python"
        )
        vm_guest = (
            vm_python / "guest"
            if (vm_python / "guest").is_dir()
            else ROOT.parents[1] / "crates/navi-vm/guest"
        )
        for script in vm_python.glob("*.py"):
            write(binary.parent / "navi-vm-python" / script.name, script.read_text())
        for guest in vm_guest.iterdir():
            if guest.is_file():
                write(
                    binary.parent / "navi-vm-python/guest" / guest.name,
                    guest.read_text(),
                    executable=bool(guest.stat().st_mode & 0o111),
                )
        dashboard=Path.home()/".local/bin/navi-vm-dashboard"
        write(dashboard,"#!/bin/sh\nexec "+shlex.quote(str(binary))+" vm dashboard\n", True)
        write(Path.home()/".local/share/applications/navi-vm.desktop",
              "[Desktop Entry]\nType=Application\nName=Navi VM\n"
              f"Exec={desktop_exec(dashboard)}\nTerminal=false\nCategories=Development;\n")
    if args.companion:
        install_executable(args.companion.resolve(), binary.with_name("anu-bot"))
    if args.tunnel:
        install_executable(args.tunnel.resolve(), binary.with_name("cloudflared"))
    skills = ROOT.parents[1] / "skills"
    if skills.is_dir():
        with tempfile.TemporaryDirectory(prefix=".skills-", dir=binary.parent) as td:
            link = Path(td) / "skills"
            link.symlink_to(skills, target_is_directory=True)
            link.replace(binary.with_name("skills"))
    if binary.with_name("anu-bot").is_file():
        connect = Path.home() / ".local/bin/navi-connect"
        write(connect, "#!/bin/sh\nexec " + shlex.quote(str(binary)) + ' connect "$@"\n', True)
        write(Path.home() / ".local/share/applications/navi-connect.desktop",
              "[Desktop Entry]\nType=Application\nName=Navi Connect\nComment=Chat, friends, messaging and routines\n"
              f"Exec={desktop_exec(connect)}\nTerminal=false\nCategories=Network;Utility;\n")
    launcher = Path.home() / ".local/bin/navi-station"
    script = ("#!/bin/sh\n"
              f"export NAVI_APP_DIR={shlex.quote(str(ROOT))}\n"
              f"exec /usr/bin/python3 -B {shlex.quote(str(ROOT / 'station_launcher.py'))}\n")
    write(launcher, script, True)
    write(Path.home() / ".local/bin/navi", script, True)
    # The assistant's prompt and the help text call `navid` by name from any shell.
    on_path = Path.home() / ".local/bin/navid"
    with tempfile.TemporaryDirectory(prefix=".navi-link-", dir=on_path.parent) as temporary:
        temporary_link = Path(temporary) / "navid"
        temporary_link.symlink_to(binary)
        temporary_link.replace(on_path)
    native = DATA / "bin/native-host"
    write(native, f"#!/bin/bash\nexec {shlex.quote(str(binary))} native \"$@\"\n", True)
    manifest = {"name":"dev.navi.station", "description":"Navi Rust orchestration station", "path":str(native), "type":"stdio", "allowed_extensions":["station@navi.local"]}
    write(Path.home() / ".mozilla/native-messaging-hosts/dev.navi.station.json", json.dumps(manifest, indent=2)+"\n")
    write(DATA / "tmux.conf", "set -g exit-empty off\nset -g remain-on-exit on\nset -g status off\nset -g mouse on\nset -g default-terminal tmux-256color\n")
    # BUG-072: no frozen PATH — the daemon composes its launch PATH at runtime
    # from NAVI_SYSTEM_PATH + this user-path snapshot + the login shell.
    home = Path.home().resolve()
    login_dirs = []
    for raw in os.environ.get("PATH", "").split(os.pathsep):
        path = Path(raw)
        if not path.is_absolute() or not path.is_dir():
            continue
        resolved = path.resolve()
        if resolved.is_relative_to(home):
            login_dirs.append(str(resolved))
    user_default = ":".join(dict.fromkeys(login_dirs + [str(home / ".local/bin")]))
    tool_path = f"{user_default}:/usr/local/bin:/usr/bin:/bin"
    opencode = shutil.which("opencode", path=tool_path) or str(home / ".opencode/bin/opencode")
    if Path(opencode).is_file() and os.access(opencode, os.X_OK):
        write(Path.home() / ".config/systemd/user/navi-opencode.service", opencode_unit(opencode, tool_path))
        write(DATA / "bin/opencode-start", "#!/bin/sh\nexec systemctl --user start navi-opencode.service\n", True)
    write(Path.home() / ".config/systemd/user/navi-terminals.service",
          terminals_unit(shutil.which("tmux", path=tool_path) or "/usr/bin/tmux", DATA))
    write(Path.home() / ".config/systemd/user/navi-station.service",
          station_unit(ROOT, binary, user_default, with_opencode=Path(opencode).is_file()))
    write(Path.home() / ".local/share/applications/navi-station.desktop", f"[Desktop Entry]\nType=Application\nName=Navi Station\nComment=Local voice and terminal orchestration\nExec={desktop_exec(launcher)}\nTerminal=false\nCategories=Development;Utility;\nStartupWMClass=navi-station\n")
    # Installing on a headless box or before logging in must not start or enable
    # a personal user service. Its unit is reloaded when This PC is first opened.
    # Starting or enabling the personal daemon here would bypass the workspace choice.
    print(f"Installed {launcher} and {Path.home() / '.local/bin/navi'}")


if __name__ == "__main__":
    main()
