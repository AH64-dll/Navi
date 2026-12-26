import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from providers import run


class Providers(unittest.TestCase):
    def invoke(self, name, model="test-model", timeout=3):
        with tempfile.TemporaryDirectory() as cwd:
            return asyncio.run(
                run(
                    name,
                    model,
                    "hello",
                    cwd,
                    timeout,
                    test_cmd=[
                        sys.executable,
                        str(Path(__file__).with_name("fake_agent.py").absolute()),
                    ],
                )
            )

    def test_adapters(self):
        for name in ["opencode", "codex"]:
            self.assertEqual(self.invoke(name), "Navi test result")
            with self.assertRaises(ValueError):
                self.invoke(name, "wrong-model")

    def test_cancel(self):
        with patch.dict(os.environ, HANG="1"):
            with self.assertRaises(TimeoutError):
                self.invoke("opencode", timeout=0.3)
