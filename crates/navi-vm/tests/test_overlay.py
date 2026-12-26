import hashlib
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import overlay

HAVE = shutil.which("qemu-img") and shutil.which("qemu-io")


def qi(*a):
    return subprocess.run(
        ["qemu-io", "-f", "qcow2", *a], capture_output=True, text=True, timeout=15
    )


@unittest.skipUnless(HAVE, "qemu-img and qemu-io required")
class TestOverlay(unittest.TestCase):
    def test_overlay(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            base, c1, c2 = d / "base.qcow2", d / "c1.qcow2", d / "c2.qcow2"
            overlay.create_disk(base)
            base.chmod(0o400)
            before = hashlib.sha256(base.read_bytes()).hexdigest()
            overlay.overlay(base, c1)
            r = qi("-c", "write -P 0x42 0 512", str(c1))
            self.assertEqual(r.returncode, 0, r.stderr)
            r = qi("-c", "read -P 0x42 0 512", str(c1))
            self.assertEqual(r.returncode, 0, r.stderr)
            overlay.overlay(base, c2)
            r = qi("-c", "read -P 0 0 512", str(c2))
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(before, hashlib.sha256(base.read_bytes()).hexdigest())
