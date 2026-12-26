"""Exercise guest screenshot capture and the independent host verifier."""

import base64
import importlib.util
import unittest

import fixture
import verify


@unittest.skipUnless(
    fixture._chromium() and importlib.util.find_spec("playwright"),
    "requires sandboxed Chromium and Playwright",
)
class Receipt(unittest.TestCase):
    def test_real_browser_receipt(self):
        receipt = fixture.run()
        png = verify.verify(receipt)
        self.assertEqual(fixture._check_png(png), png)
        with self.assertRaises(ValueError):
            verify.verify(dict(receipt, title="Wrong page"))
        for invalid in (
            png[:-2],
            png + b"extra",
            png[:20] + bytes([png[20] ^ 1]) + png[21:],
            b"not png",
        ):
            with self.subTest(length=len(invalid)), self.assertRaises(ValueError):
                verify.verify(dict(receipt, png=base64.b64encode(invalid).decode()))
