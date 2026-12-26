"""Exercise host provisioning with local disks and a simulated libvirt endpoint."""

import asyncio
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import AsyncMock, Mock, mock_open, patch

import control
import machine
import profile_status
import providers


class Pilot(unittest.TestCase):
    def test_storage_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            private = Path(tmp).resolve()
            link = private / "alias"
            link.symlink_to(private)
            with patch.dict(os.environ, NAVI_VM_ROOT=str(private)):
                self.assertEqual(control.storage_root(), private)
            for bad in ("relative", str(link), str(private / "missing")):
                with (
                    patch.dict(os.environ, NAVI_VM_ROOT=bad),
                    self.assertRaises(ValueError),
                ):
                    control.storage_root()
            private.chmod(0o755)
            with (
                patch.dict(os.environ, NAVI_VM_ROOT=str(private)),
                self.assertRaises(PermissionError),
            ):
                control.storage_root()

    @unittest.skipUnless(
        shutil.which("qemu-img"),
        "requires QEMU utils",
    )
    def test_provisioning_without_hypervisor(self):
        real_run = subprocess.run
        domains = []

        def simulate(argv, *args, **kwargs):
            if argv[0] != "virsh":
                return real_run(argv, *args, **kwargs)
            self.assertEqual(argv[1:3], ["-c", "qemu:///session"])
            if argv[3] == "create":
                self.assertEqual(argv[5], "--validate")
                domains.append(ET.parse(argv[4]))
            else:
                self.assertEqual(argv[3:], ["list", "--uuid"])
            return subprocess.CompletedProcess(argv, 0, stdout="")

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(machine, "probe", return_value={"ready": True}),
            patch.object(subprocess, "run", side_effect=simulate),
        ):
            m = machine.Machine(tmp)
            iso = Path(tmp) / "placeholder.iso"
            iso.touch()
            self.assertTrue(m.install(iso)["network"])
            self.assertTrue(m.configure()["network"])
            m.seal()
            self.assertEqual(m.base.stat().st_mode & 0o777, 0o400)
            with self.assertRaises(RuntimeError):
                m.install(iso)
            result = m.start(control.BIN, extra=1024, cpus=1)
            self.assertFalse(result["network"])
            self.assertEqual(len(domains), 3)
            self.assertEqual(domains[0].findtext("on_reboot"), "destroy")
            self.assertIsNone(domains[1].find("on_reboot"))
            for tree in domains[:2]:
                listen = tree.find("devices/graphics/listen")
                self.assertEqual(listen.attrib, {"type": "socket"})
            self.assertEqual(domains[-1].findtext("uuid"), result["uuid"])
            self.assertEqual(domains[-1].findtext("vcpu"), "1")
            self.assertIsNotNone(domains[-1].find("devices/memory"))
            self.assertIsNotNone(domains[-1].find("devices/vsock"))
            for device in ("interface", "graphics"):
                self.assertIsNone(domains[-1].find("devices/" + device))
                self.assertIsNotNone(domains[0].find("devices/" + device))
            self.assertTrue((m.root / m.active.read_text() / "guest.iso").is_file())

    def test_guest_provider_gate(self):
        for enabled in (True, False):
            config = json.dumps(
                {"enable_text": enabled, "provider": "codex", "model": "local"}
            )
            with (
                patch("sys.stdin", io.StringIO('{"goal":"hello"}')),
                patch("sys.stdout", io.StringIO()) as out,
                patch("builtins.open", mock_open(read_data=config)),
                patch.object(
                    providers, "run", new_callable=AsyncMock, return_value="ok"
                ) as run,
            ):
                if enabled:
                    providers.guest_main()
                    self.assertEqual(json.loads(out.getvalue()), {"text": "ok"})
                    self.assertEqual(
                        run.await_args.args[:3], ("codex", "local", "hello")
                    )
                else:
                    with self.assertRaises(PermissionError):
                        providers.guest_main()
                    run.assert_not_awaited()

    def test_wrong_session_and_unsupported_call(self):
        proc = Mock()
        proc.stdin.drain = AsyncMock()
        rpc = providers.RPC(proc)
        rpc.session = "expected"
        asyncio.run(
            rpc.handle(
                {
                    "method": "session/update",
                    "params": {
                        "sessionId": "other",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": "ignored"},
                        },
                    },
                }
            )
        )
        self.assertEqual(rpc.text, "")
        asyncio.run(rpc.handle({"id": 17, "method": "unsupported"}))
        error = json.loads(proc.stdin.write.call_args.args[0])
        self.assertEqual(error["error"]["code"], -32601)
        self.assertEqual(error["id"], 17)

    def test_empty_profile(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, HOME=tmp):
            info = profile_status.profile_status()["opencode_go_auth_file"]
            self.assertFalse(info["exists"])
            path = Path(info["path"])
            path.parent.mkdir(parents=True)
            path.touch(mode=0o600)
            self.assertTrue(
                profile_status.profile_status()["opencode_go_auth_file"][
                    "owner_only_permissions"
                ]
            )
            path.chmod(0o644)
            self.assertFalse(
                profile_status.profile_status()["opencode_go_auth_file"][
                    "owner_only_permissions"
                ]
            )
