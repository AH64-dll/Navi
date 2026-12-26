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

    def test_streamed_cancellation_notifies_protocol(self):
        import json

        for provider, expected_method in [
            ("opencode", "session/cancel"),
            ("codex", "turn/interrupt"),
        ]:
            with self.subTest(provider=provider), tempfile.TemporaryDirectory() as cwd:
                cancel_log = Path(cwd) / "cancel.jsonl"
                chunks = []

                async def exercise():
                    event = asyncio.Event()

                    def on_chunk(text):
                        chunks.append(text)
                        event.set()

                    await run(
                        provider,
                        "test-model",
                        "stream hello",
                        cwd,
                        timeout=5,
                        test_cmd=[
                            sys.executable,
                            str(Path(__file__).with_name("fake_agent.py").absolute()),
                        ],
                        on_chunk=on_chunk,
                        cancel_event=event,
                        cancel_grace=1.0,
                    )

                with (
                    patch.dict(
                        os.environ,
                        STREAM_WAIT="1",
                        CANCEL_LOG=str(cancel_log),
                    ),
                    self.assertRaises(asyncio.CancelledError),
                ):
                    asyncio.run(exercise())
                self.assertEqual(chunks, ["part-1 "])
                records = [
                    json.loads(line)
                    for line in cancel_log.read_text().splitlines()
                    if line.strip()
                ]
                self.assertEqual([r["method"] for r in records], [expected_method])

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
