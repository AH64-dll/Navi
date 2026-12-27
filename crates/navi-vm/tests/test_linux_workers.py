import errno
import fcntl
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import assignments
from machine import Machine
import mini
import mini_image
import monitor


class LinuxWorkers(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.runtime = self.root / "runtime"
        self.runtime.mkdir(mode=0o700)
        self.enterContext(patch.object(mini, "ROOT", self.runtime))

    def test_nested_cpu_limits_and_affinity(self):
        with patch("os.sched_getaffinity", return_value={1, 2, 3}):
            for raw, expected in [
                ("max 100000", 3),
                ("250000 100000", 2),
                ("50000 100000", 1),
                ("100 0", 1),
            ]:
                with patch(
                    "monitor._read",
                    side_effect=["0::/parent/child", "max 100000", raw, ""],
                ):
                    self.assertEqual(monitor.cpu_count(), expected)

    def test_concurrent_queues_share_admission(self):
        roots = [self.root / "a", self.root / "b"]
        machines = [Machine(root) for root in roots]
        task = assignments.enqueue(roots[1], "python", "print(42)")["id"]
        invoke = Mock()

        def first(*args):
            with self.assertRaisesRegex(RuntimeError, "Insufficient resources"):
                mini.dispatch(machines[1], roots[1], task, None, True, invoke, slot=2)
            return {}

        with (
            patch("mini.ready", return_value={"ready": True}),
            patch("mini.sample", return_value={"cpu_count": 1}),
            patch("mini.usable", return_value=4096),
        ):
            with (self.runtime / "admission.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with self.assertRaisesRegex(RuntimeError, "admission busy"):
                    mini.dispatch(
                        machines[1], roots[1], task, None, True, invoke, slot=2
                    )
            mini.dispatch(machines[0], roots[0], None, "print(1)", True, first)
            invoke.assert_not_called()
            self.assertEqual(assignments.recent(roots[1], 1, task)["state"], "queued")
            self.assertFalse(mini.marker_path(2).exists())

    def test_rejected_claim_does_not_leave_a_session(self):
        vm = Machine(self.root)
        task = assignments.enqueue(self.root, "text", "wrong type")["id"]
        with (
            patch("mini.ready", return_value={"ready": True}),
            self.assertRaises(ValueError),
        ):
            mini.dispatch(vm, self.root, task, None, True, Mock())
        self.assertFalse(mini.marker_path(1).exists())
        self.assertEqual([p for p in self.root.iterdir() if p.is_dir()], [self.runtime])

    def test_fallback_and_real_io_errors(self):
        source = self.root / "base"
        source.write_bytes(b"original")
        target = self.root / "private"
        with patch.object(fcntl, "FICLONE", 123, create=True):
            with (
                source.open("rb") as base,
                target.open("wb") as out,
                patch("fcntl.ioctl", side_effect=OSError(errno.EXDEV, "cross-device")),
            ):
                mini_image.copy_base(base, out)
                out.write(b" request")
            self.assertEqual(target.read_bytes(), b"original request")
            self.assertEqual(source.read_bytes(), b"original")
            with (
                source.open("rb") as base,
                target.open("wb") as out,
                patch("fcntl.ioctl", side_effect=OSError(errno.EIO, "disk")),
                self.assertRaises(OSError),
            ):
                mini_image.copy_base(base, out)
            self.assertEqual(target.stat().st_size, 0)
