"""Compare local executable metadata without starting tools or contacting providers."""

import json
import os
from pathlib import Path
import shutil
import tempfile

from local_gpu import RUNTIME


def inventory(binary):
    tools = {
        name: shutil.which(name)
        for name in (
            "codex",
            "opencode",
            "pi",
            "blood-browser",
            "qemu-system-x86_64",
            "virsh",
        )
    }
    tools.update({"llama-completion": RUNTIME, "navi-vm": binary})
    records = {}
    for name, location in tools.items():
        try:
            path = Path(location).resolve(strict=True) if location else None
            if path is None or not path.is_file() or not os.access(path, os.X_OK):
                records[name] = None
                continue
            stat = path.stat()
            records[name] = [str(path), stat.st_size, stat.st_mtime_ns, stat.st_ino]
        except (OSError, RuntimeError):
            records[name] = None
    return records


def check(root, binary, accept=False):
    file = root / "runtime-baseline.json"
    if file.is_symlink():
        raise ValueError("Invalid runtime baseline link")
    current = inventory(binary)
    previous = json.loads(file.read_text()) if file.exists() else None
    if previous is not None and not isinstance(previous, dict):
        raise ValueError("Invalid runtime baseline")
    changed = sorted(
        name
        for name in current
        if previous is not None and current[name] != previous.get(name)
    )
    if accept:
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            source = Path(tmp) / "baseline"
            source.write_text(json.dumps(current))
            os.replace(source, file)
    return {
        "baseline": "accepted"
        if accept
        else "missing"
        if previous is None
        else "recorded",
        "changed": changed,
        "missing": sorted(name for name, value in current.items() if not value),
    }
