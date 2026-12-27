from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import control
import offline_soak


class Soak(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("monitor._psi", return_value=0))

    def test_changed_boot_never_stopped_dispatched_or_deleted(self):
        with tempfile.TemporaryDirectory() as root, patch.object(control, "ROOT", root):
            vm = control.Machine(root)
            vm.id_file.write_text("replacement")
            vm.active.write_text("a" * 32)
            for args in [["stop"], ["fixture"], ["reset", "--confirm"]]:
                with self.assertRaisesRegex(RuntimeError, "VM changed"):
                    control.commands(args, expected_boot="original")
            self.assertTrue(vm.active.exists())

    def test_failure_retains_overlay(self):
        vm = Mock()
        vm.run.return_value = "<domain><devices/></domain>"
        with patch.object(
            control,
            "commands",
            side_effect=[
                {"uuid": "own"},
                RuntimeError("receipt failed"),
                {"stopped": True},
            ],
        ) as command:
            with self.assertRaisesRegex(RuntimeError, "receipt failed"):
                offline_soak.cycle(vm, 0)
            command.assert_called_with(["stop"], expected_boot="own")
            self.assertEqual(command.call_count, 3)

    def test_network_refused_before_job(self):
        vm = Mock()
        vm.run.return_value = "<domain><devices><interface/></devices></domain>"
        with patch.object(control, "commands", return_value={"uuid": "own"}) as command:
            with self.assertRaisesRegex(RuntimeError, "network"):
                offline_soak.cycle(vm, 0)
            command.assert_called_with(["stop"], expected_boot="own")
            self.assertEqual(command.call_count, 2)

    def test_changed_image_or_media_stops_before_cleanup(self):
        with tempfile.TemporaryDirectory() as td:
            receipt = Path(td) / "browser.png"
            receipt.write_bytes(b"changed")
            vm = Mock()
            vm.run.return_value = "<domain><devices/></domain>"
            vm.session.return_value = receipt.parent
            for expected, message in [
                ("0" * 64, "screenshot changed"),
                (None, "disk failure"),
            ]:
                health = Mock(side_effect=RuntimeError("disk failure"))
                with patch.object(
                    control,
                    "commands",
                    side_effect=[
                        {"uuid": "own"},
                        {"artifact": str(receipt)},
                        {"stopped": True},
                    ],
                ) as command:
                    with self.assertRaisesRegex(RuntimeError, message):
                        offline_soak.cycle(
                            vm, 0, expected_sha256=expected, health=health
                        )
                    command.assert_called_with(["stop"], expected_boot="own")
                    self.assertEqual(command.call_count, 3)
                    self.assertTrue(receipt.exists())

    def test_reset_checks_storage_again_before_deletion(self):
        with (
            tempfile.TemporaryDirectory() as td,
            patch.object(control, "ROOT", Path(td)),
        ):
            vm = control.Machine(td)
            vm.active.write_text("a" * 32)
            session = vm.session()
            session.mkdir()
            disk = session / "run.qcow2"
            disk.touch()
            with (
                patch("preflight._mount_healthy", side_effect=[True, False]),
                patch.object(control.Machine, "status", return_value=False),
                patch.object(control, "rust"),
                patch("assignments.reconcile"),
                self.assertRaisesRegex(RuntimeError, "VM storage"),
            ):
                control.commands(["reset", "--confirm"])
            self.assertTrue(disk.is_file())
            self.assertTrue(vm.active.exists())

    def test_hourly_suspension_and_pressure(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for suspend, passed in [(0, 47), (48 * 3600, 0)]:
                awake = 0

                def sleep(seconds):
                    nonlocal awake
                    awake += seconds

                def sample():
                    return {
                        "memory_max": -1,
                        "available_mib": 16000,
                        "pressure": awake == 0,
                    }

                output = Mock()
                with (
                    patch("offline_soak.time.monotonic", side_effect=lambda: awake),
                    patch(
                        "offline_soak.time.clock_gettime",
                        side_effect=lambda _: awake + (suspend if awake else 0),
                    ),
                    patch("offline_soak.time.sleep", side_effect=sleep),
                    patch("monitor.sample", side_effect=sample),
                    patch(
                        "offline_soak.cycle", return_value={"sha256": "a" * 64}
                    ) as cycle,
                ):
                    offline_soak.hourly(root, Mock(), output)
                output.assert_called_with(
                    state="finished", passed=passed, skipped=1, missed=47 - passed
                )
                self.assertEqual(cycle.call_count, passed)
                if passed:
                    self.assertEqual(awake, 47 * 3600)
                    self.assertEqual(
                        cycle.call_args.kwargs["expected_sha256"], "a" * 64
                    )

    def test_hourly_media_failure_and_unresolved_overlay_prevent_boot(self):
        with tempfile.TemporaryDirectory() as td, patch("offline_soak.cycle") as cycle:
            root = Path(td)
            with self.assertRaisesRegex(RuntimeError, "storage changed"):
                offline_soak.hourly(
                    root, Mock(side_effect=RuntimeError("storage changed")), Mock()
                )
            (root / "active").touch()
            with self.assertRaisesRegex(RuntimeError, "Unresolved overlay"):
                offline_soak.hourly(root, Mock(), Mock())
            (root / "active").unlink()
            (root / "active").symlink_to("missing")
            with self.assertRaisesRegex(RuntimeError, "Unresolved overlay"):
                offline_soak.hourly(root, Mock(), Mock())
            cycle.assert_not_called()
