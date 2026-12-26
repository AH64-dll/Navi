import unittest
import xml.etree.ElementTree as ET
from unittest import mock

from domain import domain
from preflight import probe, _disk, GIB

UID = "11111111-1111-1111-1111-111111111111"


class TestDomainPreflight(unittest.TestCase):
    @mock.patch("preflight.shutil.disk_usage")
    def test_guest_volume_is_measured(self, usage):
        usage.return_value.free = 64 * GIB
        self.assertTrue(_disk("/mnt/test/navi"))
        usage.assert_called_once_with("/mnt/test/navi")
        usage.return_value.free -= 1
        self.assertFalse(_disk("/mnt/test/navi"))
        usage.side_effect = OSError("volume unavailable")
        self.assertFalse(_disk("/mnt/test/navi"))

    def test_no_host_mounts_or_network(self):
        xml = domain("vm", UID, "/disk.raw", "/install.iso", 3)
        root = ET.fromstring(xml)
        self.assertFalse(root.findall(".//filesystem"))
        self.assertFalse(root.findall(".//interface"))
        self.assertNotIn("<filesystem", xml)
        self.assertNotIn("<interface", xml)

    def test_disk_ordering(self):
        xml = domain("vm", UID, "/a.raw", "/i.iso", 3, install=True)
        files = [
            d.find("source").get("file") for d in ET.fromstring(xml).findall(".//disk")
        ]
        self.assertEqual([f for f in files if f != "/i.iso"], ["/a.raw"])
        self.assertIn("/i.iso", files)
        self.assertEqual(
            ET.fromstring(xml)
            .find("./devices/disk[@device='cdrom']/boot")
            .get("order"),
            "1",
        )

    def test_cid_and_xml_escaping(self):
        xml = domain("a&b<c", UID, "/a&b.raw", "/i.iso", 7)
        root = ET.fromstring(xml)
        cid = root.find(".//vsock/cid")
        self.assertEqual(root.find("name").text, "a&b<c")
        self.assertIsNotNone(cid)
        self.assertIn("7", (cid.get("address"), cid.get("value"), cid.text))
        self.assertIn("a&amp;b&lt;c", xml)
        self.assertIn("/a&amp;b.raw", xml)

    @mock.patch("preflight.os.path.exists", return_value=False)
    @mock.patch("preflight.os.access", return_value=False)
    @mock.patch("preflight.shutil.which", return_value=None)
    def test_preflight_fail_closed(self, _which, _access, _exists):
        result = probe()
        self.assertFalse(result["ready"])
        self.assertIn("checks", result)
        self.assertTrue(result["checks"])


if __name__ == "__main__":
    unittest.main()
