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
