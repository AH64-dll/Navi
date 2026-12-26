"""Exercise the public review CLI without a personal profile or mail transport."""

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_station import BINARY


class DraftReview(unittest.TestCase):
    def test_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mailbox = root / "mail/mailbox.jsonl"
            mailbox.parent.mkdir()
            raw = "To: test@example.invalid\r\nSubject: Test\r\n\r\nHello مرحبا\r\n"

            def save(text):
                mailbox.write_text(
                    "\n".join(
                        json.dumps(dict(id=k, draft=v, raw=text))
                        for k, v in [("a", True), ("b", False)]
                    )
                )

            def call(*args, fail=False, isolated=False):
                result = subprocess.run(
                    [BINARY, "drafts", *args],
                    text=True,
                    env={
                        "HOME": tmp,
                        "NAVI_DATA_DIR": tmp,
                        "NAVI_ISOLATED": str(int(isolated)),
                    },
                    capture_output=True,
                    timeout=5,
                )
                if fail:
                    self.assertNotEqual(result.returncode, 0)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    return json.loads(result.stdout)

            save(raw)
            self.assertEqual(call("list")["drafts"], ["a"])
            call("review", "b", fail=True)
            call("review", "a", isolated=True, fail=True)
            review = call("review", "a")
            self.assertEqual(review["message"], raw)
            self.assertEqual(review["sha256"], hashlib.sha256(raw.encode()).hexdigest())
            dest = root / "draft.eml"
            args = ("export", "a", "--confirm", review["sha256"], dest)
            save(raw + "changed")
            call(*args, fail=True)
            self.assertFalse(dest.exists())
            save(raw)
            self.assertFalse(call(*args)["sent"])
            self.assertEqual(dest.read_bytes(), raw.encode())
            self.assertEqual(dest.stat().st_mode & 0o777, 0o600)
            call(*args, fail=True)


if __name__ == "__main__":
    unittest.main()
