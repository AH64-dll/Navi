import io
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bootstrap
import certificates
import control
import decisions
import machine
import verify
from simulation import simulation, summary


class Management(unittest.TestCase):
    def test_model_does_not_control_machine(self):
        ok = '{"action":"suggest_fixture","message":"Review"}'
        self.assertEqual(decisions.parse_decision(ok)["message"], "Review")
        for bad in [
            ok.replace("suggest_fixture", "destroy"),
            ok.replace('{"action"', '{"action":"ask","action"'),
            ok.replace("Review", "a\\nb"),
            "[]",
            ok + "x",
            ok.replace("}", ',"foo":true}'),
        ]:
            with self.assertRaises(ValueError):
                decisions.parse_decision(bad)

    def test_stop_refuses_other_vms(self):
        with tempfile.TemporaryDirectory() as tmp:
            m = machine.Machine(tmp)
            uid = "a7313a91-0d85-444d-8239-e130d4ec36fd"
            m.id_file.write_text(uid)
            with patch.object(
                m, "run", side_effect=[uid, "<domain><name>personal</name></domain>"]
            ) as f:
                with self.assertRaises(RuntimeError):
                    m.stop()
                self.assertEqual(f.call_count, 2)

    def test_no_unsafe_file(self):
        for png in ["", "not-a-png", "ZXZpbA==", "B" * 3000000]:
            with self.assertRaises(ValueError):
                verify.verify({"title": "Welcome to Navi", "png": png})

    def test_seed(self):
        import pycdlib

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "session"
            certificates.issue(p)
            volume = p / "guest.iso"
            bootstrap.seed(
                volume,
                p / "guest",
                control.BIN,
                Path(bootstrap.__file__).parent,
                "a" * 32,
            )
            cd = pycdlib.PyCdlib()
            cd.open(str(volume))
            try:
                for name in [
                    "key.pem",
                    "ca.pem",
                    "cert.pem",
                    "navi-vm",
                    "generation.txt",
                ]:
                    out = io.BytesIO()
                    cd.get_file_from_iso_fp(out, rr_path="/" + name)
                    if name == "navi-vm":
                        self.assertEqual(out.getvalue(), control.BIN.read_bytes())
                    if name == "key.pem":
                        self.assertEqual(
                            out.getvalue(), (p / "guest/key.pem").read_bytes()
                        )
                        self.assertNotEqual(
                            out.getvalue(), (p / "host/key.pem").read_bytes()
                        )
            finally:
                cd.close()
            self.assertEqual(volume.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                bootstrap.seed(volume, p / "guest", control.BIN, p, "a" * 32)

    def test_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            replies = [control.rust("event", tmp, "20", data=e) for e in simulation()]
            self.assertEqual(summary(replies)["planner_calls"], 2)
            self.assertEqual(
                control.rust("event", tmp, "20", data=simulation()[0])["action"],
                "duplicate",
            )

    def test_iso_builder_preference_and_missing_backend(self):
        candidates = ["xorriso", "genisoimage", "mkisofs"]
        with (
            patch(
                "bootstrap.shutil.which",
                side_effect=lambda name: "/bin/" + name if name in candidates else None,
            ),
            patch("bootstrap.subprocess.run", return_value=subprocess.CompletedProcess([], 0)),
            patch("bootstrap.find_spec") as spec,
        ):
            while candidates:
                self.assertEqual(bootstrap.iso_builder(), "/bin/" + candidates[0])
                candidates.pop(0)
            spec.assert_not_called()
            self.assertEqual(bootstrap.iso_builder(), "pycdlib")
            spec.return_value = None
            self.assertIsNone(bootstrap.iso_builder())
            with self.assertRaisesRegex(RuntimeError, "Guest ISO"):
                bootstrap._write_iso(None, None, "NAVISETUP")

    def test_iso_probe_skips_unusable_builders(self):
        with (
            patch("bootstrap.shutil.which", side_effect=lambda name: "/bin/" + name),
            patch("bootstrap.subprocess.run") as run,
            patch("bootstrap.find_spec", return_value=None),
        ):
            run.side_effect = [
                subprocess.CompletedProcess([], 127),
                subprocess.TimeoutExpired("genisoimage", 2),
                subprocess.CompletedProcess([], 0),
            ]
            self.assertEqual(bootstrap.iso_builder(), "/bin/mkisofs")
            for call in run.call_args_list:
                self.assertEqual(call.args[0][-1], "-version")
                self.assertEqual(call.kwargs["cwd"], call.kwargs["env"]["HOME"])
                self.assertEqual(set(call.kwargs["env"]), {"PATH", "HOME", "LC_ALL"})
            run.side_effect = PermissionError()
            self.assertIsNone(bootstrap.iso_builder())

    def test_iso_command_isolation(self):
        for tool in ("xorriso", "genisoimage", "mkisofs"):
            with (
                tempfile.TemporaryDirectory(prefix="iso test ") as tmp,
                patch("bootstrap.iso_builder", return_value="/bin/" + tool),
                patch("bootstrap.subprocess.run") as run,
            ):

                def write_image(args, **options):
                    self.assertEqual(options["cwd"], options["env"]["HOME"])
                    self.assertNotIn("MKISOFSRC", options["env"])
                    self.assertEqual(args[0], "/bin/" + tool)
                    self.assertEqual(
                        args[1 : args.index("-R")],
                        ["-as", "mkisofs"] if tool == "xorriso" else [],
                    )
                    Path(args[args.index("-o") + 1]).write_bytes(b"fixture")

                run.side_effect = write_image
                out = Path(tmp) / "setup.iso"
                bootstrap._write_iso(Path(tmp), out, "NAVISETUP")
                self.assertEqual(out.stat().st_mode & 0o777, 0o600)

    @patch("bootstrap.iso_builder", return_value="pycdlib")
    def test_python_iso_fallback(self, _builder):
        self.test_setup_volume()

    def test_setup_volume(self):
        import pycdlib

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "setup.iso"
            bootstrap.setup(path, Path(__file__).resolve().parents[1] / "guest")
            cd = pycdlib.PyCdlib()
            cd.open(str(path))
            try:
                self.assertEqual(cd.pvd.volume_identifier.rstrip(), b"NAVISETUP")
                for f in bootstrap.SETUP_FILES:
                    file = io.BytesIO()
                    cd.get_file_from_iso_fp(file, rr_path="/" + f)
                    self.assertTrue(file.getvalue())
            finally:
                cd.close()

    def test_store_recovers_and_resets_only_named_session(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(control, "ROOT", Path(tmp)),
        ):
            m = machine.Machine(tmp)
            active = "a" * 32
            m.active.write_text(active)
            d = Path(tmp) / active
            d.mkdir()
            (d / "guest.iso").touch()
            (d / "keep.txt").write_text("result")
            m.base.touch()
            with self.assertRaises(RuntimeError):
                control.commands(["reset"])
            control.commands(["reset", "--confirm"])
            self.assertTrue(m.base.is_file())
            self.assertEqual((d / "keep.txt").read_text(), "result")
            self.assertFalse((d / "guest.iso").exists())
