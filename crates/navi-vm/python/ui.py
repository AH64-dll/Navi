import queue
import threading
import tkinter as tk
from tkinter import messagebox


def show(invoke):
    root = tk.Tk()
    root.title("Navi VM  ·  T3 OS")
    root.configure(bg="#0a192f")
    root.geometry("760x480")
    root.grid_rowconfigure(1, weight=1)
    root.grid_columnconfigure(0, weight=1)
    jobs, results = queue.Queue(maxsize=1), queue.Queue()

    def worker():
        while True:
            cmd = jobs.get()
            try:
                results.put(invoke([cmd]))
            except Exception as exc:
                results.put(f"error: {exc}")

    threading.Thread(target=worker, daemon=True).start()

    def stop():
        try:
            results.put(invoke(["stop"]))
        except Exception as exc:
            results.put(str(exc))

    def pump():
        try:
            while True:
                result = results.get_nowait()
                out.config(state="normal")
                out.insert(tk.END, str(result) + "\n")
                out.config(state="disabled")
                out.see(tk.END)
        except queue.Empty:
            pass
        root.after(100, pump)

    def submit(cmd):
        if cmd == "stop" and not messagebox.askyesno(
            "Confirm", "Emergency stop?", parent=root
        ):
            return
        if cmd == "stop":
            threading.Thread(target=stop, daemon=True).start()
        elif not jobs.full():
            jobs.put_nowait(cmd)

    bar = tk.Frame(root, bg="#0a192f")
    bar.grid(row=0, column=0, sticky="ew", padx=10, pady=(10, 0))
    for i, cmd in enumerate(("doctor", "status", "list", "fixture", "stop")):
        tk.Button(
            bar,
            text={
                "doctor": "System check",
                "list": "Jobs",
                "fixture": "Browser test",
                "stop": "Stop VM",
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
    out.grid(row=1, column=0, sticky="nsew", padx=10, pady=10)
    submit("doctor")
    pump()
    root.mainloop()
