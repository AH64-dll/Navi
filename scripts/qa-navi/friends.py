"""Two independent binaries, their web UIs and a disposable text-only provider.

Requires Python Playwright and Blood Browser. The default run stays on loopback.
--online explicitly opts into Cloudflare Quick Tunnel using synthetic data.
"""
import argparse
import base64
import http.client
import contextlib
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import socket
import signal
import subprocess
import tempfile
import threading
import time
import urllib.request
from playwright.sync_api import sync_playwright, expect, TimeoutError as PlaywrightTimeout

requests = []


class Model(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests.append(body)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"Friday at noon works."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')

    def log_message(self, *args):
        pass


@contextlib.contextmanager
def profile(binary, folder, endpoint):
    folder.mkdir()
    env = dict(HOME=str(folder), PATH="/usr/bin:/bin", NAVI_LLM_MODEL="test",
               NAVI_LLM_BASE_URL=endpoint, NAVI_API_KEY="dummy")
    for k, v in os.environ.items():
        if k.lower() in ("http_proxy", "https_proxy", "no_proxy", "ssl_cert_dir", "ssl_cert_file"):
            env[k] = v
    child = subprocess.Popen([binary, "connect", "--port", "0", "--no-open", "--data-dir", folder],
                             env=env, cwd=folder, stdout=subprocess.DEVNULL)
    try:
        for _ in range(300):
            assert child.poll() is None, "companion exited during startup"
            try:
                info = json.loads((folder / "runtime.state").read_text())
                url = "http://127.0.0.1:" + str(info["port"])
                with urllib.request.urlopen(url + "/api/bootstrap", timeout=2) as res:
                    assert json.load(res)["active_port"] == info["port"]
                break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError("Profile failed to start")
        yield url
    finally:
        if child.poll() is None:
            child.send_signal(signal.SIGINT)
            try:
                child.wait(5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def wait_for_public_relay(page):
    # A registered tunnel can precede DNS publication. Avoid caching a negative
    # answer immediately and never retry a one-use token exchange.
    match = re.search(r"https://([a-z0-9-]+\.trycloudflare\.com)\b", page.locator("body").inner_text())
    if not match:
        raise RuntimeError("Guest preview did not identify a temporary relay")
    deadline = time.monotonic() + 90
    time.sleep(35)
    while True:
        try:
            socket.getaddrinfo(match[1], 443, type=socket.SOCK_STREAM)
            break
        except socket.gaierror:
            if time.monotonic() >= deadline:
                raise RuntimeError("Temporary relay DNS did not resolve before pairing") from None
            time.sleep(5)

    # Verify the public WebSocket route reaches the hub before spending the invite.
    with contextlib.closing(http.client.HTTPSConnection(match[1], timeout=10)) as conn:
        conn.request("GET", "/ws", headers={
            "Connection": "Upgrade", "Upgrade": "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode(),
        })
        response = conn.getresponse()
        if response.status != 401 or response.read(128) != b"missing bearer token":
            raise RuntimeError(f"Unexpected public relay authentication response ({response.status})")


def run(binary, online):
    with contextlib.ExitStack() as stack:
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        provider = stack.enter_context(http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model))
        threading.Thread(target=provider.serve_forever, daemon=True).start()
        stack.callback(provider.shutdown)
        endpoint = f"http://127.0.0.1:{provider.server_port}"
        urls = [stack.enter_context(profile(binary, root / label, endpoint)) for label in ("a", "b")]
        pw = stack.enter_context(sync_playwright())
        exe = shutil.which("blood-browser")
        if not exe:
            raise RuntimeError("Put blood-browser on PATH")
        browser = pw.chromium.launch(
            executable_path=exe, ignore_default_args=True,
            args=["serve", "--cdp", "--remote-debugging-pipe", "--no-first-page"],
        )
        stack.callback(browser.close)
        pages = []
        errors = []
        for width, url in zip((1280, 390), urls):
            page = browser.new_page(viewport={"width": width, "height": 844})
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.set_default_timeout(20000)
            page.goto(url)
            assert page.evaluate("innerWidth") == width, "Browser viewport mismatch"
            pages.append(page)
        a, b = pages
        a.locator(".chat-composer textarea").fill("Invite Sam")
        a.locator(".chat-composer textarea").press("Enter")
        expect(a.get_by_placeholder("e.g. Alex")).to_have_value("Sam")
        if not online:
            a.locator("select").first.select_option("local")
        a.get_by_role("button", name="Create Invite Code").click()
        a.locator("code.wrap-code, .notice-err").first.wait_for(timeout=50000)
        if not a.locator("code.wrap-code").count():
            raise RuntimeError(a.locator(".notice-err").first.inner_text())
        code = a.locator("code.wrap-code").inner_text()
        assert code.startswith("ac1_")
        b.locator(".chat-composer textarea").fill(code)
        b.locator(".chat-composer textarea").press("Enter")
        b.get_by_role("checkbox").first.check()
        b.get_by_placeholder("How you want their name shown").fill("Alex")
        if online:
            wait_for_public_relay(b)
        b.get_by_role("button", name="Connect Friend").click()
        for page in (b, a):
            try:
                page.get_by_text("online", exact=True).wait_for(timeout=25000)
            except PlaywrightTimeout:
                # Playwright assertion dumps can contain a one-use invite code.
                side = "guest" if page is b else "host"
                raise RuntimeError(f"Relay {side} did not come online") from None
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 2"), "overflow"
        assert not requests, "Pairing must never invoke a model"
        a.get_by_role("button", name="Chat", exact=True).click()
        a.locator(".chat-composer textarea").fill("Ask Sam’s bot what time works tomorrow")
        a.locator(".chat-composer textarea").press("Enter")
        expect(a.locator('[id^="draft-"]')).to_have_value("what time works tomorrow")
        assert not requests
        a.get_by_role("button", name="Send", exact=True).click()
        expect(a.locator(".peer-peer")).to_contain_text("Friday at noon works.", timeout=20000)
        expect(b.locator(".peer-bot")).to_contain_text("Friday at noon works.")
        assert len(requests) == 1 and not requests[0].get("tools")
        assert "what time works tomorrow" in str(requests[0]) and "ac1_" not in str(requests[0])
        b.get_by_role("button", name="Pause", exact=True).click()
        expect(a.get_by_text("Waiting for friend", exact=True)).to_be_visible(timeout=15000)
        b.get_by_role("button", name="Resume", exact=True).click()
        expect(a.get_by_text("online", exact=True)).to_be_visible(timeout=15000)
        a.on("dialog", lambda dialog: dialog.accept())
        a.get_by_role("button", name="Revoke", exact=True).click()
        expect(a.get_by_text("Connected Friends (0)", exact=True)).to_be_visible()
        assert not errors, errors
        print(json.dumps({"online": online, "profiles": 2, "widths": [1280, 390],
                          "model_calls": len(requests), "draft_review": True,
                          "pause_resume": True, "revoke": True, "result": "PASS"}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("navid", type=Path)
    parser.add_argument("--online", action="store_true")
    args = parser.parse_args()
    run(args.navid.resolve(strict=True), args.online)
