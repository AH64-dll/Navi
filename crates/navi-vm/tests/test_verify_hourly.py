from datetime import datetime, timedelta, timezone
import errno
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from verify_hourly import verify


class HourlyEvidence(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.digest = hashlib.sha256(b"fixture").hexdigest()
        self.rows = []
        self.record(0, "armed")

    def record(self, offset, state, **fields):
        stamp = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=offset)
        self.rows.append(dict(time=stamp.isoformat(), state=state, **fields))

    def boot(self, slot):
        folder = self.root / uuid4().hex
        folder.mkdir()
        image = folder / (uuid4().hex + ".png")
        image.write_bytes(b"fixture")
        self.record(slot * 3600, "starting", slot=slot)
        self.record(
            slot * 3600 + 46,
            "passed",
            slot=slot,
            uuid=str(uuid4()),
            artifact=str(image),
            sha256=self.digest,
            seconds=45.98,
        )
        return image

    def check(self):
        return verify(map(json.dumps, self.rows), self.root, self.digest)

    def test_complete_requires_final_record_and_matching_totals(self):
        for slot in range(48):
            self.boot(slot)
        self.assertEqual(self.check()["state"], "unfinished")
        self.record(47 * 3600 + 47, "finished", passed=48, skipped=0, missed=0)
        self.assertEqual(self.check()["state"], "complete")
        self.rows[-1]["passed"] = 47
        with self.assertRaises(ValueError):
            self.check()

    def test_skipped_and_missed(self):
        self.record(0, "skipped", slot=0, pressure=True, available_mib=15000)
        self.boot(1)
        self.record(48 * 3600, "finished", passed=1, skipped=1, missed=46)
        result = self.check()
        self.assertEqual((result["state"], result["missed"]), ("partial", 46))

    def test_interrupted_and_combined_runs(self):
        self.record(0, "starting", slot=0)
        self.assertEqual(self.check()["unresolved_slot"], 0)
        self.record(5, "stopped", error="disk")
        self.assertEqual(self.check()["state"], "stopped")
        self.record(6, "armed")
        with self.assertRaises(ValueError):
            self.check()

    def test_reuse_and_invalid_interval(self):
        self.boot(0)
        self.boot(1)
        for field in ("uuid", "artifact"):
            with self.subTest(field=field):
                old = self.rows[-1][field]
                self.rows[-1][field] = self.rows[2][field]
                with self.assertRaises(ValueError):
                    self.check()
                self.rows[-1][field] = old
        self.rows[-2]["time"] = self.rows[2]["time"]
        with self.assertRaises(ValueError):
            self.check()

    def test_unreadable_overlay_is_not_proof_of_reset(self):
        image = self.boot(0)
        disk = image.parent / "run.qcow2"
        original = Path.lstat

        def faulty_stat(path, *args, **kwargs):
            if path == disk:
                raise OSError(errno.EIO, "storage unavailable")
            return original(path, *args, **kwargs)

        with patch.object(Path, "lstat", faulty_stat), self.assertRaises(OSError):
            self.check()

    def test_changed_receipt_or_leftover_overlay(self):
        image = self.boot(0)
        disk = image.parent / "run.qcow2"
        disk.touch()
        with self.assertRaises(ValueError):
            self.check()
        disk.unlink()
        image.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            self.check()
        image.unlink()
        other = self.root / "original"
        other.write_bytes(b"fixture")
        image.hardlink_to(other)
        with self.assertRaises(ValueError):
            self.check()
        image.unlink()
        image.symlink_to(self.root / "other")
        image.write_bytes(b"fixture")
        with self.assertRaises(ValueError):
            self.check()
