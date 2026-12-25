"""Pure routing/consent fixtures. No external network, private screen, or credentials."""

import os
import ast
from pathlib import Path
import socket
import unittest
from unittest import mock

import workspace as ws
import workspace_browser as manual


class BrowserPolicy(unittest.TestCase):
    def test_explicit_session_consent_even_after_install(self):
        with (
            mock.patch.object(
                ws, "require", side_effect=AssertionError("no probe/network on decline")
            ),
            mock.patch.object(manual, "resolve_public", side_effect=AssertionError),
        ):
            with self.assertRaisesRegex(ValueError, "--yes"):
                ws.main(["browser", "demo", "--allow-https", "example.com"])
            with self.assertRaisesRegex(ValueError, "--yes"):
                manual.manual("demo", ["example.com"], False)

    def test_never_grants_wildcard_ip_or_port(self):
        for n in [
            "*.example.com",
            "localhost",
            "login.localhost",
            "192.0.2.1",
            "1.2.3.4:443",
            "a.test",
            "http://a.example",
            "user@a.example",
            "a.example/path",
            "a.example#frag",
            "a.example?secret",
            "a..example",
            "metadata.internal",
        ]:
            with self.subTest(n=n), self.assertRaises(ValueError):
                manual.allowed_names([n])
        self.assertEqual(
            manual.allowed_names(["ACCOUNTS.Example.com"]), ["accounts.example.com"]
        )
        for x in [[], ["a.example", "a.example"], [f"a{i}.example" for i in range(9)]]:
            with self.assertRaises(ValueError):
                manual.allowed_names(x)

    def test_pins_numeric_endpoints_rejects_mixed_private_answers(self):
        def row(ip):
            return (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))

        with mock.patch.object(
            socket, "getaddrinfo", return_value=[row("1.1.1.1"), row("1.1.1.1")]
        ):
            self.assertEqual(manual.resolve_public("fixture.example"), ["1.1.1.1"])
        for bad in (
            "127.0.0.1",
            "10.1.2.3",
            "169.254.169.254",
            "100.64.0.1",
            "224.0.0.1",
            "0.0.0.0",
        ):
            with (
                mock.patch.object(
                    socket, "getaddrinfo", return_value=[row("1.1.1.1"), row(bad)]
                ),
                self.assertRaises(ValueError),
            ):
                manual.resolve_public("fixture.example")

    def test_declining_browser_dependencies_never_executes_installer(self):
        with mock.patch.object(
            ws.subprocess, "run", side_effect=AssertionError("download")
        ):
            self.assertTrue(ws.main(["setup", "--browser"])["declined"])

    def test_event_is_bounded_and_exact(self):
        for val, valid in (
            (b"READY\n", True),
            (b"WRONG\n", False),
            (b"REA", False),
            (b"", False),
        ):
            r, w = os.pipe()
            with (
                os.fdopen(r, "rb") as reader,
                os.fdopen(w, "wb", buffering=0) as writer,
            ):
                writer.write(val)
                if valid:
                    manual.wait_window(reader, 0.04)
                else:
                    with self.assertRaisesRegex(RuntimeError, "No visible"):
                        manual.wait_window(reader, 0.04)

    def test_guest_does_not_get_owner_display_or_network(self):
        # Structural assertions against the actual builder and launcher code, not proof of live isolation.
        src = Path(manual.__file__).read_text()
        quoted = {
            n.value
            for n in ast.walk(ast.parse(src))
            if isinstance(n, ast.Constant) and isinstance(n.value, str)
        }
        self.assertIn("/tmp/.X11-unix/X1", quoted)
        self.assertIn("/profile", quoted)
        self.assertNotIn("--share-net", quoted)
        guest = (
            Path(manual.__file__).parent / "workspace_guest_browser.py"
        ).read_text()
        quoted = {
            n.value
            for n in ast.walk(ast.parse(guest))
            if isinstance(n, ast.Constant) and isinstance(n.value, str)
        }
        self.assertIn("127.0.0.1", quoted)
        self.assertNotIn("--marionette", quoted)
        self.assertNotIn("--remote-debugging-port", quoted)


if __name__ == "__main__":
    unittest.main()
