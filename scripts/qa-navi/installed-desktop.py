"""Open the installed Linux chooser in a disposable X server without selecting a workspace."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def exercise(home):
    env = {
        "HOME": str(home),
        "XDG_DATA_HOME": str(home / ".local/share"),
        "XDG_CONFIG_HOME": str(home / ".config"),
        "XDG_CACHE_HOME": str(home / ".cache"),
        "XDG_RUNTIME_DIR": str(home / "run"),
        "PATH": "/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "NO_AT_BRIDGE": "1",
        "GDK_BACKEND": "x11",
        "GIO_USE_VFS": "local",
    }
    (home / "run").mkdir(mode=0o700)
    # Use the desktop file to resolve the actual launcher. Never fall through
    # to the personal systemd session or reuse the owner's desktop bus.
    subprocess.run(
        [
            "xvfb-run",
            "-a",
            "dbus-run-session",
            "--",
            "bash",
            "-ec",
            """
        gtk-launch navi-station
        window=$(timeout 10 xdotool search --sync --onlyvisible --name 'Navi .*Choose a workspace' | head -1)
        test -n "$window"
        pid=$(xdotool getwindowpid "$window")
        grep -Fq "$HOME/.local/share/navi/source/apps/navi/station_launcher.py" "/proc/$pid/cmdline"
        """,
        ],
        env=env,
        cwd=home,
        timeout=20,
        check=True,
    )
    assert not (home / ".navi-workspaces").exists()
    assert not (home / ".local/share/navi/station.sqlite3").exists()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("binary", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="navi-desktop-") as td:
        root = Path(td)
        home = root / "clean home"
        home.mkdir(mode=0o700)
        source = root / "unpacked"
        for relative in ("apps/navi", "skills"):
            shutil.copytree(
                args.source / relative,
                source / relative,
                ignore=shutil.ignore_patterns("node_modules", "target", "__pycache__"),
            )
        subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                str(source / "apps/navi/scripts/install.py"),
                "--binary",
                str(args.binary.resolve(strict=True)),
                "--no-start",
            ],
            cwd=root,
            env={"HOME": str(home), "PATH": "/usr/bin:/bin"},
            check=True,
        )
        source.rename(root / "removed")
        exercise(home)
        print(
            "PASS installed chooser opened after moving source, no personal workspace started"
        )


if __name__ == "__main__":
    main()
