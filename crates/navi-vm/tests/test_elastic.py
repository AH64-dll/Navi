import unittest
import xml.etree.ElementTree as ET
from contextlib import nullcontext
from unittest.mock import Mock, patch

from elastic import monitor, read_memory, resize

XML = """<domain><devices><memory model="virtio-mem"><target><size>1048576</size><requested unit="MiB">128</requested><current>0</current></target></memory></devices></domain>"""


class Memory(unittest.TestCase):
    def test_read(self):
        self.assertEqual(read_memory(ET.fromstring(XML)), (1024, 128, 0))
        for data in [
            "<domain/>",
            XML.replace("1048576", "50"),
            XML.replace("128", "2048"),
        ]:
            with self.assertRaises(ValueError):
                read_memory(ET.fromstring(data))
        with self.assertRaises(ValueError):
            resize(Mock(), "uid", 12)

    @patch("time.sleep")
    def test_pending(self, sleep):
        vm = Mock()
        vm.status.side_effect = ["u", "u", None]
        vm.lock.return_value = nullcontext()
        vm.run.return_value = XML
        policy = Mock(return_value=(9216, 50, False))
        monitor(vm, policy)
        self.assertTrue(policy.call_args.kwargs["data"][-1])
        self.assertFalse(
            any(c.args[0] == "update-memory-device" for c in vm.run.call_args_list)
        )

    @patch("time.sleep")
    def test_busy_manager_skips_sample_and_rechecks_boot(self, sleep):
        vm = Mock()
        vm.status.side_effect = ["u", "replacement"]
        vm.lock.side_effect = [BlockingIOError(), nullcontext()]
        policy = Mock()
        monitor(vm, policy)
        sleep.assert_called_once_with(5)
        policy.assert_not_called()
        vm.run.assert_not_called()

    def test_io_pressure_blocks_admission_hint(self):
        from monitor import sample

        for io, expected in [(0, False), (10.5, True), (None, True)]:
            with patch("monitor._psi", side_effect=[0, 0, io]) as psi:
                stats = sample()
                psi.assert_called_with("/proc/pressure/io")
                self.assertEqual(stats["pressure"], expected)
                self.assertEqual(stats["io_pressure_avg10"], io)
