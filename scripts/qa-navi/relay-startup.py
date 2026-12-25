"""Check cold-start reliability for the persistent relay using disposable data."""
import os
from pathlib import Path
import select
import sqlite3
import subprocess
import sys
import tempfile


def check(binary, root):
    data = root / "hub"
    args = [binary, "connect", "--no-open", "--data-dir", data, "hub", "--port", "0"]
    env = dict(PATH=os.environ["PATH"], HOME=str(root))
    child = subprocess.Popen(args, env=env, cwd=root, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, bufsize=0)
    try:
        for expected in (b"owner", b"guest"):
            if not select.select([child.stdout], [], [], 8)[0]:
                raise TimeoutError("Missing relay startup output")
            fields = child.stdout.readline().split()
            assert fields and fields[0] == expected and fields[-1].startswith(b"ac1_")
        db = sqlite3.connect(data / "navi-pairs.db")
        try:
            assert db.execute("PRAGMA journal_mode").fetchone() == ("wal",)
        finally:
            db.close()
    finally:
        if child.poll() is None:
            child.kill()
        out, err = child.communicate()
    assert not out and b"locked" not in err and b"ERROR" not in err


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve(strict=True)
    for _ in range(40):
        with tempfile.TemporaryDirectory() as folder:
            check(binary, Path(folder))
    print("PASS 40 fresh relay databases, 80 labelled invites, WAL enabled and no lock errors")
