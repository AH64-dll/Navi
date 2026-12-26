#!/usr/bin/env python3
"""Navi T3 guest offline Chromium acceptance fixture."""

import base64
import shutil
import struct

TITLE = "Welcome to Navi"

WIDTH, HEIGHT = 640, 360
HTML = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>{TITLE}</title>
<style>
html,body{{margin:0;width:100%;height:100%;overflow:hidden;background:#0b1020;color:#fff;
font-family:sans-serif;display:flex;align-items:center;justify-content:center}}
main{{text-align:center}} h1{{font-size:48px;margin:0 0 24px}}
.bar{{width:320px;height:24px;margin:0 auto;background:#39c5cf;border-radius:12px}}
</style></head>
<body><main><h1>{TITLE}</h1><div class="bar" role="img" aria-label="aqua bar"></div></main></body></html>"""


def _chromium():
    for name in (
        "chromium",
        "chromium-browser",
        "google-chrome",
        "google-chrome-stable",
        "chrome",
    ):
        path = shutil.which(name)
        if path:
            return path
    return None


def _check_png(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n" or len(data) < 33 or data[12:16] != b"IHDR":
        raise AssertionError("screenshot is not a valid PNG")
    w, h = struct.unpack(">II", data[16:24])
    if (w, h) != (WIDTH, HEIGHT):
        raise AssertionError(f"unexpected screenshot size {w}x{h}")
    return data


def run():
    from playwright.sync_api import sync_playwright

    with sync_playwright() as driver:
        browser = driver.chromium.launch(
            executable_path=_chromium(),
            headless=True,
            chromium_sandbox=True,
            timeout=15000,
            args=["--disable-background-networking"],
        )
        try:
            page = browser.new_page(
                viewport={"width": WIDTH, "height": HEIGHT},
                offline=True,
                service_workers="block",
            )
            page.set_default_timeout(10000)
            page.set_content(HTML)
            title = page.title()
            if title != TITLE:
                raise ValueError("wrong title")
            png = _check_png(page.screenshot())
            return {"title": title, "png": base64.b64encode(png).decode("ascii")}
        finally:
            browser.close()
