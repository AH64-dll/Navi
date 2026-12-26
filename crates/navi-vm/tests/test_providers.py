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
        with patch.dict(os.environ, HANG="1"), self.assertRaises(TimeoutError):
            self.invoke("opencode", timeout=0.3)

    def test_config_model_selection(self):
        from unittest.mock import AsyncMock, Mock

        from providers import acp

        config = {
            "id": "provider-model",
            "category": "model",
            "currentValue": "old",
            "options": [{"options": [{"value": "chosen"}]}],
        }
        for selection in ("chosen", "old", None):
            with self.subTest(selection=selection):
                rpc = Mock()
                rpc.call = AsyncMock(
                    side_effect=[
                        {},
                        {"sessionId": "s1", "configOptions": [config]},
                        {"configOptions": [dict(config, currentValue=selection)]},
                        {"stopReason": "end_turn"},
                    ]
                )
                if selection == "chosen":
                    asyncio.run(acp(rpc, "chosen", "test", "/tmp"))
                    self.assertEqual(rpc.call.await_args.args[0], "session/prompt")
                else:
                    with self.assertRaisesRegex(ValueError, "unconfirmed"):
                        asyncio.run(acp(rpc, "chosen", "test", "/tmp"))
                    self.assertEqual(rpc.call.await_count, 3)
                self.assertEqual(
                    rpc.call.await_args_list[2].args,
                    (
                        "session/set_config_option",
                        {
                            "sessionId": "s1",
                            "configId": "provider-model",
                            "value": "chosen",
                        },
                    ),
                )
