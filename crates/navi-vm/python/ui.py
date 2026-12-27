import os
import queue
import threading
import tkinter as tk
from tkinter import messagebox, simpledialog


def format_usage(report):
    state = "Paused" if report["paused"] else "Accepting jobs"
    return (
        f"{state}    •    Planner today (UTC)    •    {report['reservations']} of {report['limit']} slots reserved\n"
        f"{report['attempts']} attempts    {report['successful']} succeeded    {report['unresolved']} unresolved\n"
        f"{report['known_tokens']:,} reported tokens    {report['unknown_usage']} attempts without totals\n"
        "For charges, check your provider statement.\n"
    )


def show(invoke):
    root = tk.Tk()
    root.title("Navi VM  ·  T3 OS")
    root.configure(bg="#0a192f")
    root.geometry("1020x540")
    root.grid_rowconfigure(2, weight=1)
    root.grid_columnconfigure(0, weight=1)
    jobs, results = queue.Queue(maxsize=1), queue.Queue()

    # Tk on Linux can wait on a pipe instead of waking every 100 ms when idle.
    reader, writer = os.pipe2(os.O_NONBLOCK | os.O_CLOEXEC)
    wake_lock = threading.Lock()
    closed = False

    def publish(value):
        with wake_lock:
            if closed:
                return
            results.put(value)
            try:
                os.write(writer, b"x")
            except BlockingIOError:
                pass  # A pending wakeup already covers this result.

    def worker():
        while True:
            cmd = jobs.get()
            try:
                value = invoke(cmd if isinstance(cmd, list) else [cmd])
                if cmd in ("usage", "pause", "resume"):
                    import json

                    value = format_usage(json.loads(value))
                publish(value)
            except Exception as exc:
                publish(f"error: {exc}")

    threading.Thread(target=worker, daemon=True).start()

    def urgent(cmd, slot):
        try:
            import json

            value = invoke([cmd, "--slot", slot] if cmd == "stop-mini" else [cmd])
            publish(
                value
                if cmd in ("stop", "stop-mini")
                else format_usage(json.loads(value))
            )
        except Exception as exc:
            publish(str(exc))

    def pump(fd, _mask):
        os.read(fd, 4096)
        try:
            while True:
                result = results.get_nowait()
                out.config(state="normal")
                out.insert(tk.END, str(result) + "\n")
                out.config(state="disabled")
                out.see(tk.END)
        except queue.Empty:
            pass

    slot_var = tk.StringVar(root, value="1")
    busy = set()

    def run_mini(args, slot):
        try:
            publish(f"Mini {slot}: {invoke(args)}")
        except Exception as exc:
            publish(f"Mini {slot}: {exc}")
        finally:
            busy.discard(slot)

    def submit(cmd):
        slot = slot_var.get()
        if cmd in ("stop", "stop-mini") and not messagebox.askyesno(
            "Confirm", "Emergency stop?", parent=root
        ):
            return
        if cmd == "mini":
            if slot in busy:
                publish(f"Mini {slot} is busy.")
                return
            tid = simpledialog.askstring("Mini", "Queued Python task ID", parent=root)
            if not tid:
                return
            try:
                import json

                task = json.loads(invoke(["queue", "--task", tid.strip()]))
                if task["kind"] != "python" or task["state"] != "queued":
                    raise ValueError("Expected queued Python")
                if not messagebox.askyesno(
                    "Run offline",
                    f"Run reviewed task in Mini {slot}?\n"
                    + task["id"]
                    + "\nProject: "
                    + (task.get("project") or "unlinked"),
                    parent=root,
                ):
                    return
                args = ["mini", "--task", task["id"], "--confirm", "--slot", slot]
                busy.add(slot)
                threading.Thread(
                    target=run_mini, args=(args, slot), daemon=True
                ).start()
                return
            except Exception as exc:
                publish(str(exc))
                return
        if cmd in ("pause", "stop", "stop-mini"):
            threading.Thread(target=urgent, args=(cmd, slot), daemon=True).start()
        elif not jobs.full():
            jobs.put_nowait(cmd)
        else:
            publish("Busy. Retry after the current request finishes.")

    bar = tk.Frame(root, bg="#0a192f")
    bar.grid(row=0, column=0, sticky="ew", padx=10, pady=(10, 0))
    for i, cmd in enumerate(
        ("doctor", "status", "list", "fixture", "stop", "mini", "stop-mini")
    ):
        tk.Button(
            bar,
            text={
                "doctor": "System check",
                "list": "Jobs",
                "fixture": "Browser test",
                "stop": "Stop T3",
                "mini": "Run Mini",
                "stop-mini": "Stop Mini",
            }.get(cmd, cmd.title()),
            command=lambda c=cmd: submit(c),
            bg="#2ec4b6",
            fg="#0a192f",
            activebackground="#5ce1e6",
            activeforeground="#0a192f",
            relief="flat",
            padx=12,
            pady=6,
        ).grid(row=0, column=i, sticky="ew", padx=4)
        bar.grid_columnconfigure(i, weight=1)
    tk.OptionMenu(bar, slot_var, "1", "2").grid(row=0, column=7)
    actions = tk.Frame(root, bg="#0a192f")
    actions.grid(row=1, column=0, sticky="ew", padx=10, pady=10)
    for i, (cmd, label) in enumerate(
        [
            ("queue", "Task queue"),
            ("sync-pending", "Sync Station"),
            ("inbox", "Inbox"),
            ("usage", "Planner usage"),
            ("runtimes", "Runtimes"),
            ("telemetry", "Telemetry"),
            ("providers", "Providers"),
            ("pause", "Pause new work"),
            ("resume", "Resume"),
        ]
    ):
        tk.Button(
            actions,
            text=label,
            command=lambda c=cmd: submit(c),
            bg="#22416a",
            fg="white",
            relief="flat",
            padx=10,
            pady=6,
        ).grid(row=i // 5, column=i % 5, sticky="ew", padx=4, pady=2)
        actions.grid_columnconfigure(i % 5, weight=1)
    out = tk.Text(
        root,
        bg="#112240",
        fg="#e6f7f7",
        insertbackground="#e6f7f7",
        relief="flat",
        wrap="word",
        font=("Consolas", 10),
        padx=10,
        pady=10,
    )
    out.grid(row=2, column=0, sticky="nsew", padx=10, pady=10)
    root.tk.createfilehandler(reader, tk.READABLE, pump)
    try:
        submit("usage")
        root.mainloop()
    finally:
        with wake_lock:
            closed = True
            root.tk.deletefilehandler(reader)
            os.close(reader)
            os.close(writer)
