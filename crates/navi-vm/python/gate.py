from __future__ import annotations

import os
import stat
from pathlib import Path

_FLAG = ".paused"
_BLOCKED = frozenset(
    {
        "mini",
        "local",
        "enqueue",
        "dispatch",
        "plan",
        "start",
        "fixture",
        "text",
        "configure",
        "install",
    }
)


def paused(root: Path) -> bool:
    root = Path(root)
    try:
        st = os.lstat(root)
    except FileNotFoundError:
        return True
    except OSError:
        return True

    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        return True

    try:
        os.lstat(root / _FLAG)
    except FileNotFoundError:
        return False
    except OSError:
        return True
    return True


def set_paused(root: Path, flag: bool) -> None:
    root = Path(root)
    target = root / _FLAG

    if flag:
        try:
            fd = os.open(
                target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
            )
        except FileExistsError:
            return
        os.close(fd)
    else:
        target.unlink(missing_ok=True)
    fd = os.open(root, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def check_allowed(root: Path, action: str) -> None:
    if action in _BLOCKED and paused(root):
        raise PermissionError(f"action {action!r} is blocked while paused")
