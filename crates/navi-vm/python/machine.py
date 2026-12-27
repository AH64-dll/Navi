"""Per-user transient libvirt domain. Only a validated, owned UUID can be stopped."""

import fcntl
import os
import secrets
import subprocess
import tempfile
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

from bootstrap import seed, setup
from certificates import issue
from domain import domain
from elastic import elastic
from overlay import create_disk, overlay
from preflight import probe
from monitor import cpu_count


class Machine:
    def __init__(self, root):
        self.root = Path(root).absolute()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        st = self.root.lstat()
        if self.root.is_symlink() or st.st_uid != os.getuid() or st.st_mode & 0o077:
            raise PermissionError("Expected private VM directory")
        self.id_file = self.root / "id"
        self.build = self.root / "install.qcow2"
        self.base = self.root / "base.qcow2"
        self.active = self.root / "active"

    def lock(self):
        # Reuse the existing lock even after a read-only remount so stop still works.
        path = self.root / "manager.lock"
        try:
            lock = path.open("rb")
        except FileNotFoundError:
            lock = path.open("a")
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return lock

    def run(self, *args):
        return subprocess.run(
            ["virsh", "-c", "qemu:///session", *args],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
            env=dict(os.environ, LC_ALL="C"),
        ).stdout.strip()

    def status(self):
        if not self.id_file.exists():
            return None
        uid = str(uuid.UUID(self.id_file.read_text().strip()))
        if uid not in self.run("list", "--uuid").splitlines():
            return None
        tree = ET.fromstring(self.run("dumpxml", uid))
        if tree.findtext("name") != "navi-" + uid or tree.findtext("uuid") != uid:
            raise RuntimeError("domain identity mismatch")
        return uid

    def stop(self):
        uid = self.status()
        if uid:
            self.run("destroy", uid)
        return bool(uid)

    def boot(self, disk, iso, install, network, configure=False, extra=0, cpus=None):
        if self.status():
            raise RuntimeError("Already running")
        if not probe(self.root)["ready"]:
            raise RuntimeError("Hardware checks failed. Run doctor.")
        if (
            not iso.is_file()
            or iso.is_symlink()
            or not disk.is_file()
            or disk.is_symlink()
        ):
            raise ValueError("Regular VM files required")
        uid = str(uuid.uuid4())
        cid = secrets.randbelow(2**30) + 3
        tree = ET.fromstring(domain("navi-" + uid, uid, disk, iso, cid, install))
        if cpus is None:
            cpus = min(4, cpu_count())
        if not 1 <= cpus <= min(128, cpu_count()):
            raise ValueError("invalid CPU count")
        tree.find("vcpu").text = str(cpus)
        if extra:
            if extra < 1024 or extra % 1024 or extra > 262144:
                raise ValueError("invalid memory ceiling")
            elastic(tree, extra)
        devices = tree.find("devices")
        if network:
            nic = ET.SubElement(devices, "interface", type="user")
            ET.SubElement(nic, "model", type="virtio")
        if install or configure:
            # Local-only graphical console for initial guest configuration.
            display = ET.SubElement(devices, "graphics", type="spice", autoport="yes")
            ET.SubElement(display, "listen", type="socket")
            ET.SubElement(display, "clipboard", copypaste="no")
            ET.SubElement(display, "filetransfer", enable="no")
        with tempfile.NamedTemporaryFile("wb", suffix=".xml", dir=self.root) as f:
            f.write(ET.tostring(tree))
            f.flush()
            self.id_file.write_text(uid)
            (self.root / "cid").write_text(str(cid))
            self.run("create", f.name, "--validate")
        return {"uuid": uid, "cid": cid, "network": network}

    def install(self, iso):
        if self.base.exists() or self.status():
            raise RuntimeError("Already initialized")
        if not probe(self.root)["ready"]:
            raise RuntimeError("Hardware checks failed. Run doctor.")
        if not iso.is_file() or iso.is_symlink():
            raise ValueError("Expected a regular T3 OS ISO")
        if not self.build.exists():
            create_disk(self.build)
        return self.boot(self.build, iso, True, True)

    def configure(self):
        if self.status() or self.base.exists() or not self.build.is_file():
            raise RuntimeError("Stop the installation before configuring")
        image = self.root / ("setup-" + uuid.uuid4().hex + ".iso")
        files = Path(__file__).resolve().parent.parent / "guest"
        if not files.is_dir():
            files = Path(__file__).resolve().parent / "guest"
        setup(image, files)
        return self.boot(self.build, image, False, True, configure=True)

    def seal(self):
        if (
            not self.id_file.exists()
            or self.status()
            or self.base.exists()
            or self.build.is_symlink()
            or not self.build.is_file()
        ):
            raise RuntimeError("Need a stopped installation and no existing base")
        subprocess.run(
            ["qemu-img", "check", "-f", "qcow2", str(self.build)],
            check=True,
            timeout=120,
        )
        self.build.chmod(0o400)
        self.build.rename(self.base)

    def start(self, binary, network=False, extra=0, cpus=None):
        if self.status() or not probe(self.root)["ready"]:
            raise RuntimeError("VM busy or checks failed")
        gen = uuid.uuid4().hex
        active = self.root / gen
        issue(active)
        self.active.write_text(gen)
        (active / "generation.txt").write_text(gen)
        overlay(self.base, active / "run.qcow2")
        seed(active / "guest.iso", active / "guest", binary, Path(__file__).parent, gen)
        return self.boot(
            active / "run.qcow2",
            active / "guest.iso",
            False,
            network,
            extra=extra,
            cpus=cpus,
        )

    def session(self):
        gen = self.active.read_text()
        if uuid.UUID(gen).hex != gen:
            raise ValueError("invalid VM generation")
        return self.root / gen
