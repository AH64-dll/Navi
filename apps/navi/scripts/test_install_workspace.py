"""Run the release installer against a disposable home; no real service or manifests."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import install


class PrebuiltInstall(unittest.TestCase):
    def test_desktop_shortcut_round_trips_spaces_quotes_and_percent(self):
        path = '/tmp/Navi trial 100% "go"/bin'
        cmd = install.desktop_exec(path).replace(chr(92)*2,chr(92))
        self.assertEqual([v.replace("%%","%") for v in shlex.split(cmd)],[path])

    def test_portable_installer_never_runs_cargo_systemctl_or_sandbox_setup(self):
        # The synthetic file is copied, never executed or assumed to be an OS build.
        with tempfile.TemporaryDirectory() as directory:
            home=Path(directory); supplied=home/'supplied-navid'; supplied.write_bytes(b'fixture'); supplied.chmod(0o700)
            data=home/'.local/share/navi'
            with patch.dict(os.environ,{'HOME':str(home)},clear=False),patch.object(install,'DATA',data), \
                    patch.object(sys,'argv',['installer','--binary',str(supplied),'--no-start']), \
                    patch.object(subprocess,'run',side_effect=AssertionError('install invoked a process')), redirect_stdout(io.StringIO()):
                with patch.object(install.shutil,'which',return_value=None):
                    install.main()
            self.assertEqual((data/'bin/navid').read_bytes(),b'fixture')
            launcher=(home/'.local/bin/navi').read_text()
            self.assertIn('station_launcher.py',launcher);self.assertNotIn('systemctl',launcher)
            self.assertTrue((home/'.local/bin/navid').is_symlink())
            units=home/'.config/systemd/user'
            self.assertIn('Requires=navi-terminals.service',(units/'navi-station.service').read_text())
            self.assertNotIn('navi-opencode.service',(units/'navi-station.service').read_text())
            self.assertIn(' -D -f ',(units/'navi-terminals.service').read_text())
            self.assertIn('terminals.sock',(units/'navi-terminals.service').read_text())
            self.assertIn('remain-on-exit on',(data/'tmux.conf').read_text())
            self.assertFalse((home/'.navi-workspaces').exists())
            self.assertFalse((home/'.config/systemd/user/default.target.wants').exists())

    def test_installed_resources_survive_source_removal_and_repair(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            home = root / "fresh home"
            data = home / ".local/share/navi"
            source = root / "extracted"
            app = source / "apps/navi"
            shutil.copytree(install.ROOT, app, ignore=shutil.ignore_patterns("node_modules", "target"))
            shutil.copytree(install.ROOT.parents[1] / "skills", source / "skills")
            binary = source / "navid"
            binary.write_bytes(b"test")
            binary.chmod(0o755)
            (app / "ui/.env").write_text("private")
            with (
                patch.dict(os.environ, {"HOME": str(home)}),
                patch.object(install, "DATA", data),
                patch.object(install, "ROOT", app),
                patch.object(sys, "argv", ["install", "--binary", str(binary)]),
                redirect_stdout(io.StringIO()),
            ):
                install.main()
                installed = data / "source/apps/navi"
                version = installed.resolve()
                install.main()
                self.assertEqual(version, installed.resolve())
                self.assertFalse((installed / "ui/.env").exists())
                (installed / "ui/index.html").write_text("broken")
                install.main()
                self.assertEqual((installed / "ui/index.html").read_bytes(),
                                 (app / "ui/index.html").read_bytes())
                repaired = installed.resolve()
                self.assertNotEqual(repaired, version)
                install.main()
                self.assertEqual(installed.resolve(), repaired)
                binary.write_bytes(b"bad update")
                (app / "station_launcher.py").unlink()
                with self.assertRaises(ValueError):
                    install.main()
                self.assertEqual((data / "bin/navid").read_bytes(), b"test")
            source.rename(root / "moved")
            self.assertTrue((data / "bin/skills/sites/INDEX.tsv").is_file())
            self.assertTrue((installed / "scripts/workspace_browser.py").is_file())
            self.assertTrue((installed / "station_launcher.py").is_file())
            for path in (home / ".local/bin/navi", home / ".config/systemd/user/navi-station.service"):
                self.assertIn(str(installed), path.read_text())
                self.assertNotIn(str(source), path.read_text())

    def test_full_bundle_install_preserves_guest_modes_and_upgrades_in_place(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            home = root / "home"
            home.mkdir(mode=0o700)
            bundle = root / "bundle"
            bundle.mkdir()
            for name, body in (
                ("navid", b"navid-v1"),
                ("anu-bot", b"anu-v1"),
                ("navi-vm", b"vm-v1"),
                ("cloudflared", b"cf-v1"),
            ):
                p = bundle / name
                p.write_bytes(body)
                p.chmod(0o755)
            data = home / ".local/share/navi"
            argv = [
                "installer",
                "--binary",
                str(bundle / "navid"),
                "--companion",
                str(bundle / "anu-bot"),
                "--vm",
                str(bundle / "navi-vm"),
                "--tunnel",
                str(bundle / "cloudflared"),
                "--no-start",
            ]
            with (
                patch.dict(os.environ, {"HOME": str(home)}, clear=False),
                patch.object(install, "DATA", data),
                patch.object(sys, "argv", argv),
                patch.object(
                    subprocess, "run", side_effect=AssertionError("unexpected process")
                ),
                redirect_stdout(io.StringIO()),
                patch.object(install.shutil, "which", return_value=None),
            ):
                install.main()
            self.assertEqual((data / "bin/navid").read_bytes(), b"navid-v1")
            self.assertEqual((data / "bin/anu-bot").read_bytes(), b"anu-v1")
            self.assertEqual((data / "bin/navi-vm").read_bytes(), b"vm-v1")
            self.assertEqual((data / "bin/cloudflared").read_bytes(), b"cf-v1")
            self.assertTrue((data / "bin/navi-vm-python/control.py").is_file())
            self.assertTrue(
                bool((data / "bin/navi-vm-python/guest/setup.sh").stat().st_mode & 0o111)
            )
            self.assertTrue(
                bool((data / "bin/navi-vm-python/guest/navi-seed").stat().st_mode & 0o111)
            )
            self.assertTrue((home / ".local/bin/navi-connect").is_file())
            self.assertTrue((home / ".local/bin/navi-vm-dashboard").is_file())
            # In-place upgrade replaces executables while preserving user data.
            (data / "user-note.txt").write_text("keep")
            (bundle / "navid").write_bytes(b"navid-v2")
            (bundle / "navi-vm").write_bytes(b"vm-v2")
            with (
                patch.dict(os.environ, {"HOME": str(home)}, clear=False),
                patch.object(install, "DATA", data),
                patch.object(sys, "argv", argv),
                patch.object(
                    subprocess, "run", side_effect=AssertionError("unexpected process")
                ),
                redirect_stdout(io.StringIO()),
                patch.object(install.shutil, "which", return_value=None),
            ):
                install.main()
            self.assertEqual((data / "bin/navid").read_bytes(), b"navid-v2")
            self.assertEqual((data / "bin/navi-vm").read_bytes(), b"vm-v2")
            self.assertEqual((data / "user-note.txt").read_text(), "keep")


if __name__=='__main__':unittest.main()
