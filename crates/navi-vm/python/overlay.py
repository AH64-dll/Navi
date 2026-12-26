import os
import subprocess
from pathlib import Path


def _guard(target: Path) -> None:
    target = target.absolute()
    if target.exists() or target.is_symlink():
        raise FileExistsError(f"{target} already exists")
    if not target.parent.is_dir():
        raise NotADirectoryError(f"parent of {target} is not a directory")
    if target.is_block_device() or target.is_char_device() or target.is_fifo():
        raise PermissionError(f"{target} is not a regular file")


def create_disk(dest: Path) -> None:
    _guard(dest)
    subprocess.run(
        ["qemu-img", "create", "-f", "qcow2", str(dest.absolute()), "64G"],
        stdout=subprocess.DEVNULL,
        check=True,
        timeout=30,
    )


def overlay(base: Path, dest: Path) -> None:
    if base.is_symlink() or not base.is_file():
        raise ValueError("invalid base disk")
    backing = Path(os.path.realpath(base)).resolve(strict=True)
    _guard(dest)
    subprocess.run(
        [
            "qemu-img",
            "create",
            "-f",
            "qcow2",
            "-F",
            "qcow2",
            "-b",
            str(backing),
            str(dest.absolute()),
        ],
        stdout=subprocess.DEVNULL,
        check=True,
        timeout=30,
    )
