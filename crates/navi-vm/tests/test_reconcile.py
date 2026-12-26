import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import meter


class Reconciliation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.statement = dict(date="1970-01-02", requests=2, tokens=30, cost="0.30")
        self.enterContext(patch("meter.time.time", return_value=86400))
        db = sqlite3.connect(self.root / "events.sqlite")
        self.addCleanup(db.close)
        db.executescript(
            "CREATE TABLE planner_events(day,planner_call);INSERT INTO planner_events VALUES(1,1),(1,1);"
        )
        meter.finish(self.root, meter.begin(self.root), {"total": 10}, True, 0.1)

    def test_match_and_difference(self):
        meter.finish(self.root, meter.begin(self.root), {"total": 20}, True, 0.2)
        self.assertEqual(meter.reconcile(self.root, self.statement)["status"], "match")
        result = meter.reconcile(self.root, dict(self.statement, cost="0.31"))
        self.assertEqual(result["status"], "mismatch")
        self.assertEqual(result["provider_minus_local"]["cost"], "0.01")

    def test_unknown_cost_and_pending(self):
        attempt = meter.begin(self.root)
        self.assertEqual(
            meter.reconcile(self.root, self.statement)["status"], "incomplete"
        )
        meter.finish(self.root, attempt, {"total": 20}, True)
        result = meter.reconcile(self.root, dict(self.statement, cost="0.10"))
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["missing_costs"], 1)

    def test_invalid_totals(self):
        for bad in [
            dict(cost="NaN"),
            dict(tokens=True),
            dict(cost="-1"),
            dict(date="yesterday"),
        ]:
            with self.assertRaises(ValueError):
                meter.reconcile(self.root, self.statement | bad)

    def test_multi_day_statement(self):
        meter.finish(self.root, meter.begin(self.root), {"total": 20}, True, 0.2)
        with patch("meter.time.time", return_value=2 * 86400):
            db = sqlite3.connect(self.root / "events.sqlite")
            try:
                db.execute("INSERT INTO planner_events VALUES(2,1)")
                db.commit()
            finally:
                db.close()
            meter.finish(self.root, meter.begin(self.root), {"total": 15}, True, 0.05)
        day2 = dict(date="1970-01-03", requests=1, tokens=15, cost="0.05")
        matched = meter.reconcile(self.root, [self.statement, day2])
        self.assertEqual(matched["status"], "match")
        self.assertEqual(matched["day_count"], 2)
        self.assertEqual(matched["local"]["known_tokens"], 45)
        self.assertEqual(matched["provider_minus_local"]["cost"], "0.00")

        mismatch = meter.reconcile(
            self.root, [self.statement, dict(day2, cost="0.08")]
        )
        self.assertEqual(mismatch["status"], "mismatch")
        self.assertEqual(mismatch["provider_minus_local"]["cost"], "0.03")

        with self.assertRaises(ValueError):
            meter.reconcile(self.root, [])
        with self.assertRaises(ValueError):
            meter.reconcile(self.root, [self.statement, self.statement])
