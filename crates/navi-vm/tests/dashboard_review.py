"""Exercise Tk emergency controls during a stalled Mini queue read."""

import json
import threading
import tkinter as tk
from unittest.mock import patch

import ui

root = tk.Tk()
blocked, release, stopped, launched = (threading.Event() for _ in range(4))
calls = []
tid = "a" * 32


def invoke(args):
    calls.append(args)
    if args[0] == "queue":
        blocked.set()
        if not release.wait(4):
            raise RuntimeError("GUI failed to service Stop Mini")
        return json.dumps(dict(id=tid, kind="python", state="queued"))
    if args[0] == "stop-mini":
        stopped.set()
        return "stop checked"
    if args[0] == "mini":
        launched.set()
        return "complete"
    raise RuntimeError("VM storage unavailable")


def wait_for(condition, then):
    if condition():
        then()
    else:
        root.after(10, wait_for, condition, then)


def exercise():
    buttons = {
        w.cget("text"): w for bar in root.winfo_children() for w in bar.winfo_children()
    }
    log = next(w for w in root.winfo_children() if isinstance(w, tk.Text))
    run = buttons["Run Mini"].invoke

    def stop():
        run()
        buttons["Stop Mini"].invoke()
        wait_for(stopped.is_set, resume)

    def resume():
        assert not launched.is_set()
        release.set()
        root.after(20, retry)

    def retry():
        if (
            not any(c[0] == "mini" for c in calls)
            and calls.count(["queue", "--task", tid]) == 1
        ):
            run()
            root.after(20, retry)
        else:
            wait_for(launched.is_set, done)

    def done():
        assert "review cancelled" in log.get("1.0", "end")
        assert "is busy" in log.get("1.0", "end")
        root.ok = True
        root.destroy()

    def start():
        root.update_idletasks()
        for button in buttons.values():
            assert (
                button.winfo_rootx() + button.winfo_width()
                <= root.winfo_rootx() + root.winfo_width()
            )
            assert button.winfo_rooty() + button.winfo_height() <= log.winfo_rooty()
        run()
        run()
        wait_for(blocked.is_set, stop)

    wait_for(lambda: "storage unavailable" in log.get("1.0", "end"), start)


with (
    patch.object(tk, "Tk", return_value=root),
    patch.object(ui.simpledialog, "askstring", side_effect=["--help", tid, tid]),
    patch.object(ui.messagebox, "askyesno", return_value=True) as confirm,
):
    root.geometry("640x440")
    root.after(0, exercise)
    root.after(8000, root.quit)
    ui.show(invoke)
    assert getattr(root, "ok", False)
    assert confirm.call_count == 2
    assert calls == [
        ["usage"],
        ["queue", "--task", tid],
        ["stop-mini", "--slot", "1"],
        ["queue", "--task", tid],
        ["mini", "--task", tid, "--confirm", "--slot", "1"],
    ], calls
    print("PASS Stop Mini during blocked review, explicit retry and single dispatch")
