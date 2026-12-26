"""Station handoff with temporary profiles. Set NAVI_TEST_MINI to a prepared runtime."""

import json
import os
from pathlib import Path
import subprocess
import unittest

from station_fixture import BINARY, StationFixture


class StationHandoff(StationFixture):
    worker_env = {}

    def vm(self, *args, source="", ok=True):
        env = self.environment.copy()
        del env["NAVI_ISOLATED"]
        proc = subprocess.run(
            [BINARY, "vm", *args],
            env=env,
            input=source,
            text=True,
            capture_output=True,
            timeout=100,
        )
        if not ok:
            self.assertNotEqual(proc.returncode, 0)
            return
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return json.loads(proc.stdout)

    def test_binding(self):
        self.vm("enqueue", "--kind", "fixture", "--project-id", "bogus", ok=False)
        self.assertEqual(self.vm("queue"), [])
        project = self.project["id"]
        task = self.vm("enqueue", "--kind", "fixture", "--project-id", project)["id"]
        self.assertEqual(self.vm("queue", "--task", task)["project"], project)
        self.vm("sync", "--task", task, ok=False)
        self.vm("cancel", "--task", task, "--confirm")
        self.vm("sync", "--task", task, ok=False)

    @unittest.skipUnless(os.getenv("NAVI_TEST_MINI"), "requires prepared Mini")
    def prepare_mini(self):
        runtime = self.folder / ".local/share/navi/mini"
        runtime.mkdir(parents=True, mode=0o700)
        for filename in ("vmlinuz", "base.cpio"):
            (runtime / filename).symlink_to(
                Path(os.environ["NAVI_TEST_MINI"]) / filename
            )

    @unittest.skipUnless(os.getenv("NAVI_TEST_MINI"), "requires prepared Mini")
    def test_concurrent_stop(self):
        from concurrent.futures import ThreadPoolExecutor
        import time

        self.prepare_mini()
        runtime = self.folder / ".local/share/navi/mini"
        with ThreadPoolExecutor(max_workers=2) as pool:

            def launch(slot, program, ok):
                job = self.vm("enqueue", "--kind", "python", source=program)["id"]
                result = pool.submit(
                    self.vm,
                    "mini",
                    "--slot",
                    str(slot),
                    "--confirm",
                    "--task",
                    job,
                    ok=ok,
                )
                marker = runtime / ("active" if slot == 1 else "active-2")
                deadline = time.monotonic() + 5
                while not marker.exists():
                    self.assertFalse(result.done())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.02)
                return job, result

            first, a = launch(1, "print('slot one')", True)
            second, b = launch(2, "while True: pass", False)
            self.vm("recover-mini", "--slot", "2", ok=False)
            self.vm("mini", "--slot", "2", "--confirm", source="pass", ok=False)
            self.assertTrue(self.vm("stop-mini", "--slot", "2")["stop_requested"])
            b.result()
            self.vm("recover-mini", "--slot", "2")
            self.assertEqual(a.result()["output"].strip(), "slot one")
            self.assertEqual(self.vm("queue", "--task", first)["state"], "completed")
            self.assertEqual(self.vm("queue", "--task", second)["state"], "review")

    @unittest.skipUnless(os.getenv("NAVI_TEST_MINI"), "requires prepared Mini")
    def test_guest(self):
        self.prepare_mini()
        project = self.project["id"]
        for code in (0, 7):
            task = self.vm(
                "enqueue",
                "--kind",
                "python",
                "--project-id",
                project,
                source=f"print('guest-only'); raise SystemExit({code})",
            )["id"]
            if code:
                self.stop()
            result = self.vm("mini", "--task", task, "--confirm")
            self.assertEqual(result["exit"], code)
            self.assertEqual(
                result["assignment"]["state"], "review" if code else "completed"
            )
            if code:
                self.assertTrue(result["station"]["pending"])
                self.assertEqual(self.vm("sync-pending")["pending_in_batch"], [task])
                self.start()
                batch = self.vm("sync-pending")
                self.assertEqual(
                    [r["task_id"] for r in batch["delivered"]], ["tsk-vm-" + task]
                )
                self.assertEqual(self.vm("sync-pending")["delivered"], [])
            else:
                self.assertEqual(result["station"]["task_id"], "tsk-vm-" + task)
            for _ in range(2):
                self.assertEqual(
                    self.vm("sync", "--task", task)["task_id"], "tsk-vm-" + task
                )
            graph = self.call("graph_get", {"project_id": project})["result"]
            self.assertIn("tsk-vm-" + task, json.dumps(graph))
            self.assertNotIn("guest-only", json.dumps(graph))
        self.assertEqual(self.vm("usage")["attempts"], 0)


if __name__ == "__main__":
    unittest.main()
