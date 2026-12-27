"""Queue, ledger, recovery and notice checks without a model or guest."""

import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

import activity
import assignments as queue
import events
import station


class Handoff(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_empty_queue_reads_do_not_initialize_files(self):
        self.assertEqual(queue.recent(self.root, 10), [])
        with self.assertRaisesRegex(ValueError, "No such assignment"):
            queue.recent(self.root, 1, "missing")
        self.assertEqual(station.pending(self.root, 10)["delivered"], [])
        self.assertIsNone(station.notify(self.root, "missing"))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_inspection_during_uncommitted_claim(self):
        tid = queue.enqueue(self.root, "text", "sample", "p")["id"]
        with queue.store(self.root) as db:
            db.execute("UPDATE assignments SET state='claimed' WHERE id=?", (tid,))
            row = queue.recent(self.root, 1, tid)
            self.assertEqual(row["state"], "queued")
            self.assertEqual(row["project"], "p")
            self.assertNotIn("goal", queue.recent(self.root, 1)[0])
            self.assertEqual(station.pending(self.root, 1)["delivered"], [])
        self.assertEqual(queue.recent(self.root, 1, tid)["state"], "claimed")
        with self.assertRaisesRegex(ValueError, "not queued"):
            queue.claim(self.root, tid, "replacement")

    def test_legacy_queue_reads_and_station_retry(self):
        tid = queue.enqueue(self.root, "fixture", "", "p")["id"]
        queue.claim(self.root, tid, "session")
        queue.finish(self.root, tid, "completed")
        with queue.store(self.root) as db:
            db.execute("DROP TABLE station_ack")
        with patch("station.request", side_effect=OSError("offline")):
            self.assertEqual(station.pending(self.root, 5)["pending_in_batch"], [tid])
        with queue.inspect_queue(self.root) as db:
            self.assertFalse(queue.has_table(db, "station_ack"))
        with patch("station.request", return_value={"ok": True}) as send:
            self.assertEqual(station.pending(self.root, 5)["delivered"], [{"ok": True}])
            self.assertEqual(station.pending(self.root, 5)["delivered"], [])
            send.assert_called_once_with("p", assignment=tid, state="completed")
        with queue.store(self.root) as db:
            db.execute("DROP TABLE station_links")
        self.assertIsNone(queue.recent(self.root, 1, tid)["project"])
        with queue.inspect_queue(self.root) as db:
            self.assertFalse(queue.has_table(db, "station_links"))

    def test_single_owner_and_cancel(self):
        root = self.root
        tid = queue.enqueue(root, "text", "private task")["id"]

        def try_claim(i):
            try:
                queue.claim(root, tid, str(i))
                return True
            except ValueError:
                return False

        with ThreadPoolExecutor(max_workers=6) as workers:
            self.assertEqual(sum(workers.map(try_claim, range(6))), 1)
        with self.assertRaises(ValueError):
            queue.finish(root, tid, "cancelled")
        queue.finish(root, tid, "completed")
        self.assertIsNone(queue.recent(root, 1, tid)["goal"])
        other = queue.enqueue(root, "python", "print(1)")["id"]
        with self.assertRaises(ValueError):
            queue.claim(root, other, "next")
        queue.finish(root, other, "cancelled")
        self.assertNotIn("goal", queue.recent(root, 1)[0])

    def test_reconcile_requires_matching_receipt(self):
        for i, expected in enumerate(["review", "review", "completed"]):
            session = self.root / f"{i:032x}"
            session.mkdir()
            tid = queue.enqueue(self.root, "fixture", "")["id"]
            self.assertEqual(
                queue.claim(self.root, tid, session.name), ("fixture", queue.FIXTURE)
            )
            if i:
                with closing(sqlite3.connect(session / "jobs.sqlite")) as db, db:
                    db.executescript(
                        "CREATE TABLE jobs(id,state); CREATE TABLE audit(job_id,seq,from_state,to_state,note,at);"
                    )
                    job = tid if i == 2 else "different"
                    db.execute("INSERT INTO jobs VALUES(?, 'completed')", (job,))
                    db.execute(
                        "INSERT INTO audit VALUES(?,1,'running','completed','ok',42)",
                        (job,),
                    )
                self.assertEqual(
                    dict(activity.jobs(self.root))[session.name][0]["history"][0][
                        "note"
                    ],
                    "ok",
                )
            queue.reconcile(self.root, session)
            queue.reconcile(self.root, session)
            row = queue.recent(self.root, 1, tid)
            self.assertEqual(row["state"], expected)
            self.assertIsNone(row["goal"])

    def test_event_identity_and_policy(self):
        root = self.root
        self.assertEqual(activity.inbox(root, 1), [])
        self.assertEqual(activity.daily_limit(root), 20)
        for value in [-1, 21]:
            with self.assertRaises(ValueError):
                activity.daily_limit(root, value)
        activity.daily_limit(root, 0)
        self.assertEqual(activity.daily_limit(root), 0)
        event = events.record("a", 1, "heartbeat", "ok")
        self.assertEqual(event["id"], events.record("a", 1, "heartbeat", "retry")["id"])
        self.assertNotEqual(event["id"], events.record("b", 1, "heartbeat", "ok")["id"])
        with self.assertRaises(ValueError):
            events.record("a", 2, "approval", "untrusted")
        with closing(sqlite3.connect(root / "events.sqlite")) as db, db:
            db.execute("CREATE TABLE planner_events(id,job,kind,action,ts)")
            for action in ["pending", "template_notice", "human_review", "ignored"]:
                db.execute(
                    "INSERT INTO planner_events VALUES('a','b','k',?,0)", (action,)
                )
        self.assertEqual(
            [r["action"] for r in activity.inbox(root, 2)],
            ["human_review", "template_notice"],
        )

    def test_invalid_queue_and_links(self):
        for kind, goal in [
            ("text", " "),
            ("text", "é" * 2049),
            ("other", "ok"),
            ("python", "x" * 65537),
        ]:
            with self.assertRaises(ValueError):
                queue.enqueue(self.root, kind, goal)
        link = self.root / "assignments.sqlite"
        link.symlink_to(self.root / "missing")
        with self.assertRaises(ValueError):
            queue.recent(self.root, 1)
        with self.assertRaises(ValueError), activity.reader(link):
            pass
