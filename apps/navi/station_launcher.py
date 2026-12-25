#!/usr/bin/python3
"""Choose a workspace before starting a station. No automatic personal fallback."""
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent


def workspace(*args, timeout=90):
    proc = subprocess.run([sys.executable, "-B", str(ROOT/"scripts/workspace.py"), *args],
                          capture_output=True, text=True, timeout=timeout)
    try:
        reply = json.loads(proc.stdout)
    except ValueError as e:
        raise RuntimeError("The workspace helper returned no result.") from e
    if not isinstance(reply, dict):
        raise RuntimeError("The workspace helper returned no status.")
    if proc.returncode:
        raise RuntimeError(reply.get("error") or reply.get("reason") or "Workspace operation failed.")
    return reply


def inspect_runtime(run=workspace):
    probe = run("probe")
    if probe.get("ready") is True and probe.get("installed") is True:
        return "ready", ""
    if probe.get("installed") is False and probe.get("ready") is False:
        return "missing", str(probe.get("reason") or "Optional runtime not installed.")
    return "blocked", str(probe.get("reason") or "Unable to verify Linux namespace support.")


def start_sandbox(approved=False, run=workspace):
    """Never fetch before consent. Never translate failure into opening This PC."""
    state, message = inspect_runtime(run)
    if state == "missing":
        if approved is not True:
            raise RuntimeError("Nothing was downloaded. Select This PC to use your normal station.")
        report = run("setup","--yes",timeout=620)
        if report.get("ready") is not True:
            raise RuntimeError(report.get("reason") or "Setup did not enable a sandbox.")
    elif state != "ready":
        raise RuntimeError(message)
    live = run("sandbox","default")
    if (live.get("ready") is not True or live.get("mode") != "sandbox" or
            live.get("os_sandbox") is not True or live.get("name") != "default"):
        raise RuntimeError("The private station did not verify. No personal window was opened.")
    data, runtime = live.get("data_dir"), live.get("runtime_dir")
    if not all(isinstance(p,str) and Path(p).is_absolute() for p in (data,runtime)) or data == runtime:
        raise RuntimeError("No verified private profile paths. Not opening a station.")
    return {**os.environ,"NAVI_DATA_DIR":data,"NAVI_RUNTIME_DIR":runtime,
            "NAVI_ISOLATED":"1","NAVI_WINDOW_MODE":"sandbox"}


def start_this_pc():
    env = dict(os.environ)
    for key in ("NAVI_DATA_DIR","NAVI_RUNTIME_DIR","NAVI_ISOLATED","NAVI_WINDOW_MODE"):
        env.pop(key,None)
    env["NAVI_WINDOW_MODE"] = "personal"
    binary = Path(env.get("NAVI_BINARY") or Path.home()/".local/share/navi/bin/navid")
    def personal_ready():
        try:
            child = subprocess.run([str(binary),"rpc",'{"op":"ping"}'],env=env,timeout=2,text=True,capture_output=True)
            reply = json.loads(child.stdout)
            result = reply.get("result") if isinstance(reply, dict) else None
            scope = result.get("workspace") if isinstance(result, dict) else None
            return (not child.returncode and isinstance(scope, dict) and reply.get("ok") is True
                    and scope.get("mode") == "personal")
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return False
    if not personal_ready():
        reload_result = subprocess.run(["systemctl","--user","daemon-reload"],env=env,
                                       text=True,capture_output=True,timeout=15)
        if reload_result.returncode:
            raise RuntimeError("This PC requires a Linux graphical login with a systemd user session.")
        result = subprocess.run(["systemctl","--user","start","navi-station.service"],env=env,
                                text=True,capture_output=True,timeout=30)
        if result.returncode:
            raise RuntimeError("This PC could not start. Check the installed navi-station user service.")
        until = time.monotonic()+6
        while time.monotonic() < until:
            if personal_ready(): break
            time.sleep(.125)
        else:
            raise RuntimeError("This PC did not confirm its scope. No window was opened.")
    return env


def main():
    try:
        import gi
        gi.require_version("Gtk","3.0")
        from gi.repository import Gtk, GLib
    except (ImportError, ValueError) as exc:
        print("Navi’s Linux chooser needs PyGObject and GTK 3 introspection bindings: "+str(exc), file=sys.stderr)
        return 1
    if not Gtk.init_check(None)[0]:
        print("A graphical display is needed to choose a workspace. Nothing was started.", file=sys.stderr)
        return 1
    screen = Gtk.Window(title="Navi · Choose a workspace")
    screen.set_position(Gtk.WindowPosition.CENTER)
    screen.set_default_size(500,310)
    scroll = Gtk.ScrolledWindow()
    scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    scroll.set_min_content_height(220)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
    box.set_border_width(20)
    scroll.add(box)
    screen.add(scroll)
    def label(text):
        widget = Gtk.Label(label=text,xalign=0)
        widget.set_line_wrap(True)
        widget.set_max_width_chars(64)
        box.pack_start(widget,False,True,0)
        return widget
    label("NAVI   /   WORKSPACE")
    label("").set_markup('<span size="xx-large" weight="bold">Where should Navi work?</span>')
    label("Choose a boundary for this session. Switching is never automatic.")
    sandbox = Gtk.Button.new_with_mnemonic("_Sandbox")
    pc = Gtk.Button.new_with_mnemonic("_This PC")
    for button,detail in ((sandbox,"A separate persistent profile. Your personal desktop stays detached."),
                          (pc,"Your normal station. Agents may work with local files and accounts.")):
        box.pack_start(button,False,True,0)
        label(detail)
    connect_button = Gtk.Button.new_with_mnemonic("Navi _Connect")
    connect_cli = Path.home() / ".local/bin/navi-connect"
    if connect_cli.is_file() and os.environ.get("NAVI_ISOLATED") != "1":
        box.pack_start(connect_button,False,True,0)
        label("Chat, friends and routines in your browser. Uses your personal Connect profile.")
        def open_connect(_):
            try:
                subprocess.Popen([str(connect_cli)], start_new_session=True)
                feedback.set_text("Opening Navi Connect in your default browser…")
            except OSError as err:
                feedback.set_text(str(err))
        connect_button.connect("clicked",open_connect)
    feedback=label("")
    spinner=Gtk.Spinner()
    spinner.set_halign(Gtk.Align.START)
    box.pack_start(spinner,False,False,0)
    busy_start = False
    closed = False
    def release(text):
        nonlocal busy_start
        if closed:
            return False
        busy_start = False
        feedback.set_text(text)
        spinner.stop()
        sandbox.set_sensitive(True)
        pc.set_sensitive(True)
        connect_button.set_sensitive(True)
    def work(job, done):
        def task():
            try: value=job()
            except Exception as exc:
                GLib.idle_add(release,str(exc))
                return
            GLib.idle_add(done,value)
        threading.Thread(target=task,daemon=True).start()
    def open_station(env):
        if closed:
            return False
        try:
            file="sandbox_window.py" if env["NAVI_WINDOW_MODE"]=="sandbox" else "window.py"
            os.execve(sys.executable,[sys.executable,"-B",str(ROOT/file)],env)
        except OSError as err: release(str(err))
    def checked(result):
        nonlocal busy_start
        if closed:
            return False
        state,detail=result
        if state=="blocked":
            release(detail+" No other workspace was opened.")
            return
        approved=False
        if state=="missing":
            dialog=Gtk.MessageDialog(transient_for=screen,modal=True,message_type=Gtk.MessageType.QUESTION,
                                     buttons=Gtk.ButtonsType.NONE,text="Download the sandbox runtime?")
            dialog.format_secondary_text("Install the optional Linux isolation tools from your distribution. "
                                         "You may be asked for administrator approval. Not now skips the download.")
            dialog.add_button("Not now",Gtk.ResponseType.CANCEL)
            dialog.add_button("Download and continue",Gtk.ResponseType.OK)
            dialog.set_default_response(Gtk.ResponseType.CANCEL)
            approved=dialog.run()==Gtk.ResponseType.OK
            dialog.destroy()
            if not approved:
                release("Nothing was downloaded. This PC is still available.")
                return
        busy_start = True
        feedback.set_text("Preparing the private workspace…")
        work(lambda:start_sandbox(approved),open_station)
    def start_graphical_pc():
        # Missing WebKit would otherwise close the chooser after starting a daemon.
        # Import only on this path: the lightweight private station does not need it.
        try:
            gi.require_version("WebKit2","4.1")
            from gi.repository import WebKit2
            WebKit2.get_major_version()
        except (ImportError, ValueError) as exc:
            raise RuntimeError("This PC needs WebKit2GTK 4.1 and its GTK introspection bindings. "
                               "Install them from your distribution, then try again.") from exc
        return start_this_pc()

    def choose(button):
        nonlocal busy_start
        if not button.get_sensitive(): return
        sandbox.set_sensitive(False)
        pc.set_sensitive(False)
        connect_button.set_sensitive(False)
        spinner.start()
        if button is sandbox:
            feedback.set_text("Checking Linux isolation support…")
            work(inspect_runtime,checked)
        else:
            busy_start = True
            feedback.set_text("Opening This PC…")
            work(start_graphical_pc,open_station)
    sandbox.connect("clicked",choose)
    pc.connect("clicked",choose)
    def closing(*unused):
        if busy_start:
            feedback.set_text("Navi is finishing the requested setup. If a package prompt is open, complete or cancel it first.")
            return True
        return False
    def destroyed(*unused):
        nonlocal closed
        closed = True
        Gtk.main_quit()
    screen.connect("delete-event", closing)
    screen.connect("destroy", destroyed)
    screen.show_all()
    Gtk.main()
    return 0


if __name__=="__main__":
    raise SystemExit(main())
