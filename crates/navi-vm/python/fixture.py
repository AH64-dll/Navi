#!/usr/bin/env python3
"""Navi T3 guest offline Blood Browser acceptance fixture."""

import base64
import json
import shutil
import subprocess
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


def _check_png(data):
    if data[:8] != b"\x89PNG\r\n\x1a\n" or len(data) < 33 or data[12:16] != b"IHDR":
        raise AssertionError("screenshot is not a valid PNG")
    w, h = struct.unpack(">II", data[16:24])
    if (w, h) != (WIDTH, HEIGHT):
        raise AssertionError(f"unexpected screenshot size {w}x{h}")
    return data


def run():
    browser = shutil.which("blood-browser")
    if not browser:
        raise RuntimeError("Blood Browser is required for the offline fixture")
    result = subprocess.run(
        [
            browser,
            "render",
            "--html",
            HTML,
            "--viewport",
            f"{WIDTH}x{HEIGHT}",
            "--outputs",
            "data,screenshot",
            "--script",
            "document.title",
        ],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=20,
        check=True,
    )
    receipt = json.loads(result.stdout)
    if receipt["data"] != TITLE:
        raise ValueError("wrong title")
    shot = receipt["screenshot"]
    if shot["content_type"] != "image/png":
        raise ValueError("expected PNG")
    _check_png(base64.b64decode(shot["base64"], validate=True))
    return {"title": receipt["data"], "png": shot["base64"]}
