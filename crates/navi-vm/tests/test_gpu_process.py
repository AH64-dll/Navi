"""Exercise the real lock and subprocess lifecycle without a GPU."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class Contention(unittest.TestCase):
    def test_independent_profiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            model = home / "model.gguf"
            model.write_bytes(b"GGUF")
            runtime = (
                home
                / ".local/share/navi/runtime/llama-b11540/llama-b11540/llama-completion"
            )
            runtime.parent.mkdir(parents=True)
            runtime.write_text("""#!/bin/sh
if [ "$1" = "--list-devices" ]; then
    echo "Vulkan0: NVIDIA Fixture (6144 MiB, 4096 MiB free)"
else
    sleep 1
    echo synthetic
fi
""")
            runtime.chmod(0o700)
            stub = home / "sitecustomize.py"
            stub.write_text(
                "import monitor\nmonitor.sample = lambda: {'pressure': False}\nmonitor.usable = lambda stats: 8192\n"
            )
            script = Path(__file__).resolve().with_name("gpu_contention.py")
            env = dict(
                os.environ,
                HOME=tmp,
                PYTHONPATH=os.pathsep.join([tmp, str(script.parents[1] / "python")]),
            )
            result = subprocess.run(
                [sys.executable, "-B", script, "--model", model, "--confirm"],
                env=env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("two profiles completed sequentially", result.stdout)
