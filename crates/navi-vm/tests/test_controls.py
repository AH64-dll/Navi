import sqlite3
import tempfile
import time
import unittest
from pathlib import Path

import gate
import meter


class TestGateAndMeter(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_gate_pause(self):
        gate.set_paused(self.root, True)
        self.assertTrue(gate.paused(self.root))
        for a in ("plan", "start", "fixture", "text", "configure", "install"):
            with self.assertRaises(PermissionError):
                gate.check_allowed(self.root, a)
        for a in ("stop", "reset", "status"):
            gate.check_allowed(self.root, a)
        gate.set_paused(self.root, False)
        self.assertFalse(gate.paused(self.root))
        gate.check_allowed(self.root, "plan")

    def test_meter_report_mixed(self):
        con = sqlite3.connect(self.root / "events.sqlite")
        con.execute("CREATE TABLE planner_events (day INTEGER, planner_call INTEGER)")
        today = int(time.time() // 86400)
        con.executemany(
            "INSERT INTO planner_events VALUES (?, ?)",
            [(today, 1), (today, 1), (today, 0), (today - 1, 1)],
        )
        con.commit()
        con.close()

        done = meter.begin(self.root)
        meter.begin(self.root)
        unknown = meter.begin(self.root)
        meter.finish(self.root, done, {"total": 10}, True)
        meter.finish(self.root, unknown, None, True)

        r = meter.report(self.root)
        self.assertEqual(r["attempts"], 3)
        self.assertEqual(r["successful"], 2)
        self.assertEqual(r["unresolved"], 1)
        self.assertEqual(r["known_tokens"], 10)
        self.assertEqual(r["unknown_usage"], 1)
        self.assertEqual(r["reservations"], 2)

    def test_control_integration(self):
        import io
        import sys
        from unittest.mock import patch

        import control

        def ask():
            with patch.object(
                sys,
                "stdin",
                io.TextIOWrapper(
                    io.BytesIO(
                        b'{"job":"j","id":"a","kind":"user_request","reason":"test"}'
                    )
                ),
            ):
                return control.commands(["plan", "--confirm"])

        with (
            patch.object(control, "ROOT", self.root),
            patch("decisions.plan", return_value={"usage": {"total": 50}}) as call,
        ):
            self.assertTrue(control.commands(["pause"])["paused"])
            with self.assertRaises(PermissionError):
                ask()
            call.assert_not_called()
            self.assertFalse(control.commands(["resume"])["paused"])
            ask()
            self.assertEqual(ask()["action"], "duplicate")
            call.assert_called_once()
            stats = control.commands(["usage"])
            self.assertEqual(
                (stats["reservations"], stats["attempts"], stats["known_tokens"]),
                (1, 1, 50),
            )

    def test_unusable_totals_are_unknown(self):
        for value in (True, -1, "50", 2**80):
            attempt = meter.begin(self.root)
            meter.finish(self.root, attempt, {"total": value}, True)
        data = meter.report(self.root)
        self.assertEqual(data["known_tokens"], 0)
        self.assertEqual(data["unknown_usage"], 4)

    def test_broken_link_blocks_work(self):
        (self.root / ".paused").symlink_to(self.root / "missing")
        self.assertTrue(gate.paused(self.root))
        gate.set_paused(self.root, False)
        self.assertFalse(gate.paused(self.root))

    def test_no_duplicate_finish(self):
        attempt = meter.begin(self.root)
        meter.finish(self.root, attempt, {"total": 123}, True)
        with self.assertRaises(ValueError):
            meter.finish(self.root, attempt, {"total": 1}, True)
        self.assertEqual(meter.report(self.root)["known_tokens"], 123)
