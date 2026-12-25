"""Run the release installer against a disposable home; no real service or manifests."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import shlex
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


if __name__=='__main__':unittest.main()
