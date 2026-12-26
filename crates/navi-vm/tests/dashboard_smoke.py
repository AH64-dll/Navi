import json
import tempfile
import tkinter as tk
from pathlib import Path

import control
import ui

with tempfile.TemporaryDirectory() as tmp:
    control.ROOT = Path(tmp)
    old = tk.Tk
    root = old()
    tk.Tk = lambda: root

    def check():
        buttons = {
            w.cget("text"): w
            for bar in root.winfo_children()
            for w in bar.winfo_children()
        }
        log = next(w for w in root.winfo_children() if isinstance(w, tk.Text))
        assert "Accepting jobs" in log.get("1.0", "end")
        buttons["Pause new work"].invoke()

        def paused():
            assert "Paused" in log.get("1.0", "end")
            buttons["Resume"].invoke()
            root.after(500, done)

        def done():
            assert log.get("1.0", "end").count("Accepting jobs") == 2
            root.ok = True
            root.destroy()

        root.after(500, paused)

    root.after(500, check)
    root.after(4000, root.quit)
    ui.show(lambda args: json.dumps(control.commands(args)))
    assert getattr(root, "ok", False)
    print("Tk dashboard pause and resume passed")
