"""Offline contract tests; namespace-positive runs are an explicit, separate gate."""

import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest import mock

import workspace as ws


class Workspace(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="navi-workspace-test-")
        self.home = Path(self.temp.name)
        self.env = mock.patch.dict(
            os.environ, {"HOME": str(self.home), "NAVI_TEST_SECRET": "synthetic"}
        )
        self.env.start()
        self.runs = []

    def tearDown(self):
        for p in self.runs:
            shutil.rmtree(p, ignore_errors=True)
        self.env.stop()
        self.temp.cleanup()

    def make(self, name):
        p = ws.profile(name, True)
        self.runs.append(p["runtime_dir"])
        return p

    def test_decline_has_no_download_or_state(self):
        with (
            mock.patch.object(
                ws.subprocess, "run", side_effect=AssertionError("unexpected install")
            ),
            mock.patch.object(ws, "profile", side_effect=AssertionError),
        ):
            self.assertTrue(ws.main(["setup"])["declined"])
        self.assertEqual(list(self.home.iterdir()), [])

    def test_readonly_status(self):
        self.assertFalse(ws.main(["status", "test"])["ready"])
        self.assertFalse((self.home / ".navi-workspaces").exists())

    def test_no_fallback_or_data_when_runtime_blocked(self):
        with mock.patch.object(
            ws, "probe", return_value={"ready": False, "reason": "kernel policy"}
        ):
            with self.assertRaisesRegex(RuntimeError, "no fallback"):
                ws.launch("test")
        self.assertFalse((self.home / ".navi-workspaces").exists())

    def test_rejects_invalid_names_and_symlinks(self):
        for n in (
            "a/b",
            ".",
            "../x",
            "host",
            "this-pc",
            "personal",
            "A",
            "-flag",
            "x" * 33,
            "",
        ):
            with self.subTest(n=n), self.assertRaises(ValueError):
                ws.profile(n, True)
        alias = self.home / ".navi-workspaces"
        alias.symlink_to(self.home, target_is_directory=True)
        with self.assertRaises(ValueError):
            ws.profile("valid", True)

    def test_no_adoption_of_shared_or_borrowed_dirs(self):
        p = self.make("valid")
        d = Path(p["browser_dir"])
        d.chmod(0o755)
        with self.assertRaises(ValueError):
            ws.profile("valid")
        d.chmod(0o700)
        d.rmdir()
        d.symlink_to(self.home, target_is_directory=True)
        with self.assertRaises(ValueError):
            ws.profile("valid")

    def test_dummy_browser_identity_survives_reopen_but_does_not_cross_profiles(self):
        a, b = self.make("first"), self.make("second")
        for key in ("home_dir", "data_dir", "runtime_dir", "browser_dir"):
            self.assertNotEqual(a[key], b[key])
            self.assertEqual(Path(a[key]).stat().st_mode & 0o777, 0o700)
        (Path(a["browser_dir"]) / "fixture-user.txt").write_text("fictional-alice")
        self.assertEqual(
            (Path(ws.profile("first")["browser_dir"]) / "fixture-user.txt").read_text(),
            "fictional-alice",
        )
        self.assertFalse(
            (Path(ws.profile("second")["browser_dir"]) / "fixture-user.txt").exists()
        )
        self.assertFalse((self.home / ".mozilla").exists())

    def test_no_inputs_from_host_environment_or_devices(self):
        p = self.make("test")
        with (
            mock.patch.object(ws, "prog", return_value="/usr/bin/bwrap"),
            ws.proof_fd("test") as fd,
        ):
            args = ws.instance(p, fd)
        for key in (
            "--unshare-user",
            "--unshare-pid",
            "--unshare-ipc",
            "--unshare-net",
            "--unshare-uts",
            "--clearenv",
            "--disable-userns",
        ):
            self.assertIn(key, args)
        for k in (
            "--share-net",
            "--dev-bind",
            "DISPLAY",
            "SSH_AUTH_SOCK",
            "/dev/dri",
            "synthetic",
            str(self.home),
            "/home",
            "/etc",
            "/tmp/.X11-unix",
        ):
            self.assertNotIn(k, args)
        self.assertEqual(set(ws.CLEAN), {"PATH", "LANG"})

    def test_rejects_foreign_socket(self):
        for identity in (
            {"mode": "personal", "name": None, "os_sandbox": False},
            {"mode": "sandbox", "name": "other", "os_sandbox": True},
        ):
            with mock.patch.object(
                ws, "rpc", return_value={"ok": True, "result": {"workspace": identity}}
            ):
                with self.assertRaisesRegex(RuntimeError, "Socket does not belong"):
                    ws.running({"name": "test"})

    def test_existing_blocked_runtime_not_reinstalled(self):
        with (
            mock.patch.object(
                ws,
                "probe",
                return_value={
                    "installed": True,
                    "ready": False,
                    "reason": "kernel policy",
                },
            ),
            mock.patch.object(ws.subprocess, "run", side_effect=AssertionError),
        ):
            self.assertFalse(ws.setup(True)["ready"])

    def test_fedora_dnf_setup_requests_expected_packages(self):
        tools = {"pkexec": "/usr/bin/pkexec", "dnf": "/usr/bin/dnf"}

        def fake_prog(*names):
            for name in names:
                if name in tools:
                    return tools[name]
            return None

        called = []

        def fake_run(argv, **kwargs):
            called.append(argv)
            tools.update({"Xephyr": "/usr/bin/Xephyr", "firefox": "/usr/bin/firefox"})
            return mock.Mock(returncode=0)

        with (
            mock.patch.object(ws, "prog", side_effect=fake_prog),
            mock.patch.object(
                ws,
                "probe",
                side_effect=[
                    {"installed": False, "ready": False, "reason": "missing"},
                    {"installed": True, "ready": True, "reason": "ok"},
                ],
            ),
            mock.patch.object(ws.subprocess, "run", side_effect=fake_run),
        ):
            result = ws.setup(True, browser=True)
        self.assertTrue(result["ready"])
        self.assertEqual(
            called,
            [
                [
                    "/usr/bin/pkexec",
                    "/usr/bin/dnf",
                    "install",
                    "-y",
                    "--setopt=install_weak_deps=False",
                    "bubblewrap",
                    "xorg-x11-server-Xephyr",
                    "firefox",
                ]
            ],
        )


if __name__ == "__main__":
    unittest.main()
