import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import assignments
import batch
import gate
import local_gpu


class Local(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.model = self.root / "test.gguf"
        self.model.write_bytes(b"GGUF")
        self.task = assignments.enqueue(self.root, "text", "Synthetic")["id"]
        self.enterContext(patch.object(local_gpu, "LOCK", self.root / "lock"))

    def state(self):
        return assignments.recent(self.root, 1, self.task)["state"]

    def test_exclusive_and_pause(self):
        with local_gpu.exclusive(), self.assertRaises(RuntimeError):
            local_gpu.run(self.root, self.task, self.model)
        gate.set_paused(self.root, True)
        with self.assertRaises(PermissionError):
            local_gpu.run(self.root, self.task, self.model)
        self.assertEqual(self.state(), "queued")

    @patch("local_gpu.monitor.usable", return_value=8192)
    @patch("local_gpu.monitor.sample", return_value={"pressure": False})
    @patch("local_gpu.subprocess.run")
    def test_selection(self, devices, *unused):
        devices.return_value.stderr = ""
        devices.return_value.stdout = "Vulkan0: NVIDIA Sample (6144 MiB, 100 MiB free)"
        with self.assertRaises(RuntimeError):
            local_gpu.device(self.model)
        devices.return_value.stdout += (
            "\n Vulkan1: NVIDIA Test (8192 MiB, 4096 MiB free)"
        )
        self.assertEqual(local_gpu.device(self.model), "Vulkan1")

    @patch("local_gpu.device", return_value="Vulkan1")
    def test_cancelled_job_never_requeued(self, _):
        with (
            patch("local_gpu.complete", side_effect=KeyboardInterrupt),
            self.assertRaises(KeyboardInterrupt),
        ):
            local_gpu.run(self.root, self.task, self.model)
        self.assertEqual(self.state(), "review")
        with self.assertRaises(ValueError):
            local_gpu.run(self.root, self.task, self.model)

    def test_recover_local_only(self):
        generation = "a" * 32
        session = self.root / generation
        session.mkdir()
        assignments.claim(self.root, self.task, generation)
        with self.assertRaises(FileNotFoundError):
            local_gpu.recover(self.root, self.task)
        (session / "local").write_text(self.task)
        local_gpu.recover(self.root, self.task)
        self.assertEqual(self.state(), "review")

    def test_batch_preflight_and_stop(self):
        other = assignments.enqueue(self.root, "python", "print(3)")["id"]
        command = Mock(return_value={"assignment": {"state": "review"}})
        args = ["--confirm", "--task", other, "--task", self.task]
        with self.assertRaises(ValueError):
            batch.run(self.root, args, command)
        command.assert_not_called()
        result = batch.run(self.root, args + ["--model", str(self.model)], command)
        command.assert_called_once_with(["mini", "--task", other, "--confirm"])
        self.assertEqual(result["remaining"], 1)

    @patch("monitor._psi", return_value=0)
    @patch("batch.time.sleep")
    def test_fixture_retains_failure(self, *unused):
        command = Mock(
            side_effect=[{"uuid": "own", "network": False}, RuntimeError("failed"), {}]
        )
        with self.assertRaises(RuntimeError):
            batch.fixture(command, "a" * 32)
        command.assert_called_with(["stop"], expected_boot="own")
        self.assertEqual(command.call_count, 3)

    @patch("batch.time.sleep")
    def test_io_stall_before_claim_preserves_overlay(self, _):
        command = Mock(side_effect=[{"uuid": "own", "network": False}, {}])
        with (
            patch("monitor._psi", side_effect=[0, 80]),
            self.assertRaisesRegex(RuntimeError, "Storage pressure"),
        ):
            batch.fixture(command, "b" * 32)
        command.assert_called_with(["stop"], expected_boot="own")
        self.assertEqual(command.call_count, 2)

    def test_runtime_change_is_sticky_until_accepted(self):
        import runtime_watch

        binary = self.root / "worker"
        binary.write_text("one")
        binary.chmod(0o700)

        def check():
            return runtime_watch.check(self.root, binary)

        self.assertEqual(check()["baseline"], "missing")
        runtime_watch.check(self.root, binary, True)
        binary.write_text("replacement")
        for _ in range(2):
            self.assertIn("navi-vm", check()["changed"])
        runtime_watch.check(self.root, binary, True)
        self.assertEqual(check()["changed"], [])

    @patch("local_gpu.device", return_value="Vulkan1")
    def test_local_run_records_notice_and_notifies_station_on_failure(self, _):
        seen = []
        notified = []

        def fake_notify(root, task):
            notified.append(task)
            return {"pending": True, "retry": "navid vm sync --task " + task}

        with (
            patch("local_gpu.complete", side_effect=RuntimeError("boom")),
            patch("local_gpu.station.notify", side_effect=fake_notify),
            self.assertRaisesRegex(RuntimeError, "boom"),
        ):
            local_gpu.run(self.root, self.task, self.model, observe=seen.append)
        self.assertEqual(self.state(), "review")
        self.assertEqual(notified, [self.task])
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]["kind"], "unknown_failure")

        second = assignments.enqueue(self.root, "text", "Synthetic ok")["id"]
        seen.clear()
        notified.clear()
        with (
            patch("local_gpu.complete", return_value="Paris"),
            patch("local_gpu.station.notify", side_effect=fake_notify),
        ):
            receipt = local_gpu.run(
                self.root, second, self.model, observe=lambda ev: {"action": ev["kind"]}
            )
        self.assertEqual(receipt["assignment"]["state"], "completed")
        self.assertEqual(receipt["notice"], {"action": "verified_done"})
        self.assertEqual(notified, [second])
        self.assertGreaterEqual(receipt["elapsed_ms"], 0)

    def test_telemetry_snapshot(self):
        import monitor

        snap = monitor.telemetry()
        self.assertIn("available_mib", snap)
        self.assertIn("psi_avg10", snap)
        self.assertEqual(set(snap["psi_avg10"]), {"cpu", "memory", "io"})
        self.assertIsInstance(snap["gpus"], list)
