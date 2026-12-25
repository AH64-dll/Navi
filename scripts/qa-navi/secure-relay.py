"""Exercise the long-lived relay behind a real HTTPS/WSS reverse proxy.

Builds temporary certificates with OpenSSL. Only the disposable clients in this
test trust the local CA. No system certificate or network settings are changed.
"""
import asyncio
import json
import os
from pathlib import Path
import socket
import ssl
import sqlite3
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request


def certs(root):
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=root, capture_output=True, check=True)
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj",
            "/CN=Navi QA", "-keyout", "ca.key", "-out", "ca.pem")
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
            "-keyout", "server.key", "-out", "server.csr")
    (root / "extensions").write_text("subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
    openssl("x509", "-req", "-days", "1", "-in", "server.csr", "-CA", "ca.pem",
            "-CAkey", "ca.key", "-CAcreateserial", "-extfile", "extensions", "-out", "server.pem")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(root / "server.pem", root / "server.key")
    return ctx


async def run(binary, root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    async def copy(reader, writer):
        try:
            while data := await reader.read(65536):
                writer.write(data)
                await writer.drain()
        except (OSError, asyncio.CancelledError):
            pass
        finally:
            writer.close()

    async def proxy(reader, writer):
        try:
            remote, upstream = await asyncio.open_connection("127.0.0.1", port)
        except ConnectionRefusedError:
            writer.close()
            return
        await asyncio.gather(copy(reader, upstream), copy(remote, writer))

    server = await asyncio.start_server(proxy, "127.0.0.1", 0, ssl=certs(root))
    origin = "https://127.0.0.1:" + str(server.sockets[0].getsockname()[1])
    env = dict(PATH=os.environ["PATH"], HOME=str(root), NAVI_RELAY_ORIGIN=origin,
               SSL_CERT_FILE=str(root / "ca.pem"))
    children = []

    async def start(name, *args):
        folder = root / name
        child = await asyncio.create_subprocess_exec(
            binary, "connect", "--no-open", "--data-dir", folder, *args,
            env=env, cwd=root, stdout=asyncio.subprocess.PIPE)
        children.append(child)
        if name == "hub":
            codes = []
            for role in ("owner", "guest"):
                line = (await asyncio.wait_for(child.stdout.readline(), 10)).decode()
                fields = line.split()
                if not fields or fields[0] != role or not fields[-1].startswith("ac1_"):
                    raise RuntimeError(f"Hub startup did not produce a labelled {role} invite")
                codes.append(fields[-1])
            assert codes[0] != codes[1]
            con = sqlite3.connect(folder / "navi-pairs.db")
            try:
                assert con.execute("PRAGMA journal_mode").fetchone() == ("wal",)
            finally:
                con.close()
            return codes
        for _ in range(200):
            if (folder / "runtime.state").exists():
                return json.loads((folder / "runtime.state").read_text())
            await asyncio.sleep(.05)
        raise TimeoutError(name)

    def call(profile, path, payload):
        req = urllib.request.Request("http://127.0.0.1:" + str(profile["port"]) + "/api/peers" + path,
                                     data=None if payload is None else json.dumps(payload).encode(),
                                     headers={"X-CSRF-Token": profile["csrf_token"],
                                              "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=12) as res:
                return json.load(res)
        except urllib.error.HTTPError as error:
            detail = json.load(error).get("error", "unknown error")
            raise RuntimeError(f"Relay test {path} failed with HTTP {error.code}: {detail}") from error

    async def api(profile, path="", payload=None):
        return await asyncio.to_thread(call, profile, path, payload)

    async def ready(profile, count):
        for _ in range(200):
            items = (await api(profile))["peers"]
            if len(items) == 1 and items[0]["status"] == "online" and len(items[0]["messages"]) == count:
                return items[0]
            await asyncio.sleep(.05)
        raise TimeoutError("expected online profile with " + str(count) + " messages")

    try:
        invites = await start("hub", "hub", "--port", str(port), "--public-url", origin)
        a, b = await asyncio.gather(start("a", "--port", "0"), start("b", "--port", "0"))
        await asyncio.sleep(.5)
        for profile, code in zip([a, b], invites):
            result = await api(profile, "/accept", {"invite_code": code})
            assert result["ok"]
        alice, bob = await asyncio.gather(ready(a, 0), ready(b, 0))
        await api(a, f'/{alice["id"]}/send', {"message": "First test"})
        assert (await ready(b, 1))["messages"][0]["content"] == "First test"
        # Restart the guest process, preserving only its private data directory.
        guest = next(c for c in children if c.pid == b["pid"])
        guest.terminate()
        await guest.wait()
        (root / "b/runtime.state").unlink(missing_ok=True)
        b = await start("b", "--port", "0")
        await asyncio.sleep(.5)
        await asyncio.gather(ready(a, 1), ready(b, 1))
        await api(b, f'/{bob["id"]}/send', {"message": "Reconnected"})
        assert (await ready(a, 2))["messages"][-1]["content"] == "Reconnected"
        # Simulate an abrupt hub restart with no guest or owner re-pairing.
        hub = children[0]
        hub.kill()
        await hub.wait()
        for _ in range(100):
            if all(peer["peers"][0]["status"] != "online" for peer in
                   await asyncio.gather(api(a), api(b))):
                break
            await asyncio.sleep(.05)
        else:
            raise TimeoutError("Peers did not notice relay shutdown")
        fresh = await start("hub", "hub", "--port", str(port), "--public-url", origin)
        assert set(fresh).isdisjoint(invites)
        await asyncio.gather(ready(a, 2), ready(b, 2))
        await api(a, f'/{alice["id"]}/send', {"message": "After hub restart"})
        assert (await ready(b, 3))["messages"][-1]["content"] == "After hub restart"
        print("PASS verified HTTPS and WSS, WAL, guest and relay restarts, bidirectional delivery")
    finally:
        for child in children:
            if child.returncode is None:
                child.terminate()
            await child.wait()
        server.close()
        await server.wait_closed()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        asyncio.run(asyncio.wait_for(run(Path(sys.argv[1]).resolve(strict=True), Path(tmp)), 60))
