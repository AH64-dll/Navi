import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import control
import monitor
import preflight


class Host(unittest.TestCase):
    def test_parent_budget_limits_unlimited_child(self):
        files = {
            "/proc/self/cgroup": "0::/user.slice/agent/job\n",
            "/sys/fs/cgroup/user.slice/agent/job/memory.max": "max",
            "/sys/fs/cgroup/user.slice/agent/memory.max": str(8 << 30),
            "/sys/fs/cgroup/user.slice/agent/memory.current": str(1 << 30),
            "/sys/fs/cgroup/user.slice/memory.max": str(16 << 30),
            "/sys/fs/cgroup/user.slice/memory.current": str(14 << 30),
            "/proc/meminfo": "MemAvailable: 16777216 kB",
        }
        with patch("monitor._read", side_effect=lambda p: files.get(str(p), "")):
            self.assertEqual(monitor.usable(), 2048)
            del files["/sys/fs/cgroup/user.slice/memory.current"]
            self.assertEqual(monitor.usable(), 0)

    def test_vm_and_home_capacity_are_independent(self):
        minimum = 64 * preflight.GIB
        for free, shortfall in [(minimum, 0), (minimum - 1, 1), (None, None)]:
            with (
                self.subTest(free=free),
                patch("preflight._free_bytes", side_effect=[free, 1024]) as capacity,
                patch("preflight._mount_healthy", return_value=True),
                patch("preflight._virsh", return_value=True),
            ):
                report = preflight.probe(Path("/vm"))
                self.assertEqual(capacity.call_count, 2)
                self.assertEqual(report["checks"]["disk_free_64gib"], shortfall == 0)
                self.assertEqual(report["storage"]["vm_free_bytes"], free)
                self.assertEqual(report["storage"]["vm_shortfall_bytes"], shortfall)
                self.assertEqual(report["storage"]["home_free_bytes"], 1024)

    def test_one_pressure_snapshot(self):
        with (
            patch("monitor._psi", side_effect=[0, 0, float("nan")]) as psi,
            patch("monitor._nvidia_gpus", return_value=[]),
            patch("os.sched_getaffinity", return_value={2, 4}),
        ):
            info = monitor.telemetry()
            self.assertEqual(psi.call_count, 3)
            self.assertTrue(info["pressure"])
            self.assertEqual(info["cpu_count"], 2)

    def test_mount_identity_and_emergency_remount(self):
        for options, expected in [
            ("rw", True),
            ("rw,emergency_ro", False),
            ("ro", False),
        ]:
            mounts = f"19 1 0:13 / / rw - btrfs /dev/fake rw\n20 1 0:44 / /tmp rw - btrfs /dev/fake {options}\n"
            with (
                patch.object(Path, "read_text", return_value="mnt_id: 20\n"),
                patch("preflight.open", return_value=io.StringIO(mounts)),
            ):
                self.assertEqual(preflight._mount_healthy("/tmp"), expected)

    def test_ext4_error_counter(self):
        for count, expected in [("1", False), ("0", True)]:
            with (
                patch.object(Path, "read_text", side_effect=["mnt_id: 4\n", count]),
                patch.object(Path, "resolve", return_value=Path("/sys/block/sdb1")),
                patch(
                    "preflight.open",
                    return_value=io.StringIO(
                        "4 1 8:17 / /tmp rw - ext4 /dev/sdb1 rw,errors=remount-ro\n"
                    ),
                ),
            ):
                self.assertEqual(preflight._mount_healthy("/tmp"), expected)

    def test_storage_failure_blocks_jobs_but_keeps_stop(self):
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(control, "ROOT", Path(temp)),
            patch("preflight._mount_healthy", return_value=False),
        ):
            for args in [
                ["start"],
                ["dispatch", "--task", "a" * 32, "--confirm"],
                ["mini", "--confirm"],
            ]:
                with self.assertRaisesRegex(RuntimeError, "VM storage"):
                    control.commands(args)
            self.assertEqual(list(Path(temp).iterdir()), [])
            (Path(temp) / "manager.lock").touch()
            self.assertFalse(control.commands(["stop"])["stopped"])

    def test_excess_cpus_before_session_creation(self):
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(control, "ROOT", Path(temp)),
            patch("control.cpu_count", return_value=2),
            patch("control.doctor") as doctor,
        ):
            with self.assertRaisesRegex(ValueError, "CPU affinity"):
                control.commands(["start", "--cpus", "4"])
            doctor.assert_not_called()
            self.assertFalse((Path(temp) / "active").exists())

    def test_desktop_path_finds_local_uv_without_downloads(self):
        import sys

        with (
            patch.dict(sys.modules, {"ui": None, "tkinter": None}),
            patch("control.shutil.which", return_value=None),
            patch("control.subprocess.check_output", side_effect=FileNotFoundError) as run,
            self.assertRaisesRegex(RuntimeError, "python3-tkinter"),
        ):
            del sys.modules["ui"]
            control.commands(["dashboard"])
        command = run.call_args.args[0]
        self.assertEqual(command[0], str(Path.home() / ".local/bin/uv"))
        self.assertIn("--offline", command)

    def test_missing_tk_and_uv_message(self):
        import sys

        with (
            patch.dict(sys.modules, {"tkinter": None}),
            patch("control.subprocess.check_output", side_effect=FileNotFoundError),
            self.assertRaisesRegex(RuntimeError, "python3-tkinter"),
        ):
            control.commands(["dashboard"])


class MiniStorage(unittest.TestCase):
    def test_doctor_rejects_unhealthy_queue_even_with_free_space(self):
        import mini

        with (
            tempfile.TemporaryDirectory() as td,
            patch.object(control, "ROOT", Path(td) / "queue"),
            patch.object(mini, "ROOT", Path(td) / "runtime"),
            patch("preflight._mount_healthy", side_effect=lambda p: p != control.ROOT),
            patch("preflight._disk", return_value=True),
            patch("preflight._virsh", return_value=True),
            patch("control.rust", return_value={}),
            patch("runtime_watch.check") as baseline,
        ):
            result = control.doctor()
            self.assertTrue(result["mini"]["checks"]["space"])
            self.assertFalse(result["mini"]["checks"]["storage_healthy"])
            self.assertFalse(result["mini"]["ready"])
            baseline.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, "VM storage"):
                control.commands(["prepare-mini", "--kernel", "/unused", "--confirm"])
            self.assertEqual(list(Path(td).iterdir()), [])

    def test_bad_runtime_blocks_preparation_before_lock(self):
        import mini

        with (
            tempfile.TemporaryDirectory() as td,
            patch.object(mini, "ROOT", Path(td) / "runtime"),
            patch("preflight._mount_healthy", side_effect=lambda p: p != mini.ROOT),
            patch("preflight.shutil.disk_usage", side_effect=OSError("I/O error")),
        ):
            report = mini.ready(storage=Path(td))
            self.assertFalse(report["checks"]["runtime_healthy"])
            self.assertFalse(report["checks"]["space"])
            self.assertFalse(report["ready"])
            with self.assertRaisesRegex(RuntimeError, "VM storage"):
                mini.prepare(Path(__file__))
            self.assertFalse(mini.ROOT.exists())

    def test_baseline_io_failure_preserves_report(self):
        with (
            patch("preflight._mount_healthy", return_value=True),
            patch("preflight._virsh", return_value=True),
            patch("control.rust", return_value={}),
            patch("runtime_watch.check", side_effect=OSError("I/O error")),
        ):
            report = control.doctor()
            self.assertEqual(report["runtime_changes"]["baseline"], "unavailable")
            for result in (report, report["mini"]):
                self.assertFalse(result["checks"]["storage_healthy"])
                self.assertFalse(result["ready"])
