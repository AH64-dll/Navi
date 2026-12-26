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
