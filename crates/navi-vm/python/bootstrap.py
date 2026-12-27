"""Build a per-boot read-only guest seed ISO with a local ISO builder."""

from importlib.util import find_spec
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

GUEST_FILES = ("cert.pem", "key.pem", "ca.pem")
SETUP_FILES = (
    "navi-seed",
    "navi-worker.service",
    "navi-seed.service",
    "setup.sh",
    "install-blood.sh",
)
BINARY_NAME = "navi-vm"


def _copy(src, dst, mode):
    """Copy one regular file into the staging tree, read-only."""
    if src.is_symlink() or not src.is_file():
        raise ValueError("Invalid seed file")
    shutil.copyfile(src, dst)
    dst.chmod(mode)


def seed(out, guest, binary, scripts, generation):
    """Create ISO at out, refusing to overwrite an existing path."""
    out, guest, binary, scripts = map(Path, (out, guest, binary, scripts))
    if out.exists():
        raise FileExistsError(out)
    with tempfile.TemporaryDirectory(dir=out.parent) as td:
        stage = Path(td) / "root"
        stage.mkdir()
        for name in GUEST_FILES:
            _copy(guest / name, stage / name, 0o444)
        _copy(binary, stage / BINARY_NAME, 0o555)
        gen = stage / "generation.txt"
        gen.write_text(generation, encoding="utf-8")
        gen.chmod(0o444)
        return _write_iso(stage, out, "NAVISEED")


def setup(out, guest_files):
    with tempfile.TemporaryDirectory(dir=out.parent) as td:
        stage = Path(td) / "root"
        stage.mkdir()
        for name in SETUP_FILES:
            _copy(guest_files / name, stage / name, 0o444)
        return _write_iso(stage, out, "NAVISETUP")


def iso_builder():
    """Report the same backend used for setup and per-boot seed media."""
    for name in ("xorriso", "genisoimage", "mkisofs"):
        if executable := shutil.which(name):
            return os.path.abspath(executable)
    return "pycdlib" if find_spec("pycdlib") else None


def _write_iso(stage, out, label):
    builder = iso_builder()
    if not builder:
        raise RuntimeError(
            "Guest ISO creation requires xorriso, genisoimage, mkisofs or pycdlib. "
            "Run navid vm doctor."
        )
    with tempfile.TemporaryDirectory(dir=out.parent) as td:
        iso = Path(td) / "seed.iso"
        if builder != "pycdlib":
            # Keep personal and project mkisofs defaults out of the guest image.
            command = [builder]
            if Path(builder).name == "xorriso":
                command.extend(["-as", "mkisofs"])
            subprocess.run(
                [
                    *command,
                    "-R",
                    "-V",
                    label,
                    "-o",
                    str(iso.absolute()),
                    str(stage.absolute()),
                ],
                cwd=td,
                env={
                    "HOME": os.path.abspath(td),
                    "PATH": os.environ.get("PATH", os.defpath),
                    "LC_ALL": "C",
                },
                check=True,
                capture_output=True,
                timeout=45,
            )
        else:
            import pycdlib

            image = pycdlib.PyCdlib()
            image.new(rock_ridge="1.09", vol_ident=label)
            try:
                for i, entry in enumerate(sorted(stage.iterdir())):
                    image.add_file(
                        str(entry), iso_path=f"/NAV{i}.BIN;1", rr_name=entry.name
                    )
                image.write(str(iso))
            finally:
                image.close()
        iso.chmod(0o600)
        os.link(iso, out)
    return out
