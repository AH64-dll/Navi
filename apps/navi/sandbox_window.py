#!/usr/bin/python3
"""Restricted station: no personal WebKit view, terminal, accounts or desktop bridge."""
import json
import math
import os
import re
import selectors
import subprocess
import sys
import threading
import time
from station_launcher import ROOT, workspace


def verified_practice(result):
    ms=result.get("elapsed_ms")
    if (result.get("ready") is not True or result.get("verified") is not True or result.get("opened")!="settings"
            or result.get("name")!="default" or result.get("mode")!="sandbox"
            or isinstance(ms,bool) or not isinstance(ms,(float,int)) or not math.isfinite(ms) or ms<0):
        raise RuntimeError("The browser did not verify the Settings page.")
    return f"Settings opened and verified. Click to readback: {ms:g} ms (excludes startup)."


def grant_list(value):
    """Validate the user's list locally before showing the per-session consent."""
    hosts = [s.strip().lower() for s in value.split(",")]
    if not 1 <= len(hosts) <= 8 or len(set(hosts)) != len(hosts):
        raise ValueError("Enter one to eight different public hostnames separated by commas.")
    for host in hosts:
        labels = host.split(".")
        if (len(host)>253 or len(labels)<2 or any(not re.fullmatch("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", l) for l in labels)
                or not re.fullmatch("[a-z][a-z0-9-]*", labels[-1])
                or host.endswith((".localhost",".local",".internal",".test",".invalid",".onion",".arpa"))):
            raise ValueError("Enter exact public hostnames only, not links, wildcards or addresses.")
    return hosts


def manual_reply_stream(proc, opened, deadline):
    """Only a verified mapped-window event updates readiness; bounded local protocol."""
    pending = bytearray()
    result = None
    saw_open = False
    with selectors.DefaultSelector() as events:
        events.register(proc.stdout, selectors.EVENT_READ)
        while True:
            time_left = deadline - time.monotonic()
            if time_left <= 0 or not events.select(time_left):
                raise RuntimeError("Private browser did not report back before timeout.")
            data = os.read(proc.stdout.fileno(), 4096)
            if not data:
                break
            pending.extend(data)
            if len(pending) > 16_384:
                raise RuntimeError("The private browser returned an oversized message.")
            while b"\n" in pending:
                cut = pending.index(b"\n")
                line = bytes(pending[:cut])
                del pending[:cut+1]
                reply = json.loads(line)
                if not isinstance(reply, dict) or result is not None:
                    raise RuntimeError("The private browser returned an unexpected response.")
                if "event" not in reply:
                    result = reply
                    continue
                if (saw_open or reply.get("event") != "opened" or reply.get("mode") != "sandbox"
                        or reply.get("name") != "default" or reply.get("scope") != "manual"
                        or reply.get("window_verified") is not True):
                    raise RuntimeError("The private browser did not verify its window.")
                saw_open = True
                opened()
    if pending or not isinstance(result, dict):
        raise RuntimeError("The private browser did not finish its report.")
    if proc.wait(timeout=max(.01,deadline-time.monotonic())):
        raise RuntimeError(result.get("error") or "Private browser failed.")
    if not saw_open:
        raise RuntimeError("Private browser returned without a verified window.")
    return result


def streamed_workspace(*argv, timeout, opened):
    with subprocess.Popen([sys.executable, "-B", str(ROOT/"scripts/workspace.py"), *argv],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            return manual_reply_stream(proc, opened, time.monotonic()+timeout)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    proc.kill()


def open_manual(hosts, approved=False, run=workspace, *, opened=None):
    if approved is not True:
        raise RuntimeError("No browser opened; no network access was granted.")
    argv = ["browser","default"]
    for host in grant_list(",".join(hosts)):
        argv.extend(["--allow-https",host])
    if opened is None:
        result = run(*argv,"--yes",timeout=1850)
    else:
        result = streamed_workspace(*argv,"--events","--yes",timeout=1850,opened=opened)
    if (result.get("name") != "default" or result.get("mode") != "sandbox" or
            result.get("scope") != "manual" or result.get("closed") is not True):
        raise RuntimeError("The separate browser did not confirm closure.")
    return "Separate browser closed. Sign-in status was not checked."


def main():
    if os.environ.get("NAVI_WINDOW_MODE")!="sandbox" or os.environ.get("NAVI_ISOLATED")!="1":
        raise RuntimeError("Select Sandbox in the Navi launcher.")
    live=workspace("status","default")
    if (live.get("ready") is not True or live.get("os_sandbox") is not True
            or live.get("name")!="default" or live.get("mode")!="sandbox"
            or live.get("data_dir")!=os.environ.get("NAVI_DATA_DIR")
            or live.get("runtime_dir")!=os.environ.get("NAVI_RUNTIME_DIR")):
        raise RuntimeError("No verified private station. No personal workspace was opened.")
    import gi
    gi.require_version("Gtk","3.0")
    from gi.repository import Gtk,GLib
    screen=Gtk.Window(title="Navi · Sandbox")
    screen.set_position(Gtk.WindowPosition.CENTER)
    screen.set_default_size(520,360)
    scroll = Gtk.ScrolledWindow()
    scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    scroll.set_min_content_height(235)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
    box.set_border_width(20)
    scroll.add(box)
    screen.add(scroll)
    def label(text):
        widget=Gtk.Label(label=text,xalign=0)
        widget.set_line_wrap(True)
        widget.set_max_width_chars(64)
        box.pack_start(widget,False,True,0)
        return widget
    label("NAVI   /   SANDBOX")
    label("").set_markup('<span size="xx-large" weight="bold">Private workspace</span>')
    label("Profile: default  ·  Linux isolation verified at launch")
    label("Run the offline Settings check, or open a separate browser you control. "
          "No personal profile is imported. Agent terminals and desktop control are unavailable here.")
    test=Gtk.Button(label="Test browser")
    setup=Gtk.Button(label="Install optional browser tools…")
    manual=Gtk.Button(label="Open private browser…")
    stop=Gtk.Button(label="Stop sandbox")
    for widget in (test,manual,setup,stop): box.pack_start(widget,False,True,0)
    feedback=label("Ready to test. Closing this window alone leaves the workspace running.")
    feedback.set_selectable(True)
    def consent(title, description, action):
        dialog=Gtk.MessageDialog(transient_for=screen,modal=True,message_type=Gtk.MessageType.QUESTION,
                                 buttons=Gtk.ButtonsType.NONE,text=title)
        dialog.format_secondary_text(description)
        dialog.add_button("Cancel",Gtk.ResponseType.CANCEL)
        dialog.add_button(action,Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        yes=dialog.run()==Gtk.ResponseType.OK
        dialog.destroy()
        return yes

    def destinations():
        dialog=Gtk.Dialog(title="Where may the private browser connect?",transient_for=screen,modal=True)
        dialog.add_button("Cancel",Gtk.ResponseType.CANCEL)
        dialog.add_button("Review",Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        row=dialog.get_content_area()
        row.set_border_width(16)
        row.set_spacing(10)
        caption=Gtk.Label(label="Exact HTTPS hostnames for this session (comma separated):",xalign=0)
        row.pack_start(caption,False,True,0)
        entry=Gtk.Entry()
        entry.set_max_length(2048)
        entry.set_placeholder_text("site.example, auth.site.example")
        entry.get_accessible().set_name("Allowed HTTPS hostnames")
        row.pack_start(entry,False,True,0)
        entry.connect("activate", lambda *_: dialog.response(Gtk.ResponseType.OK) if entry.get_text().strip() else None)
        dialog.show_all()
        entry.grab_focus()
        ok=dialog.run()==Gtk.ResponseType.OK
        text=entry.get_text().strip()
        dialog.destroy()
        if not ok or not text: return None
        return grant_list(text)

    active_manual=False
    generation=0
    stopped=False
    closed=False
    active_operation=None
    def choose(button):
        nonlocal active_manual, generation, active_operation
        if not button.get_sensitive() or stopped or closed: return
        allowed=None
        if button is manual:
            try: allowed=destinations()
            except ValueError as exc:
                feedback.set_text(str(exc));return
            if not allowed or not consent("Allow these hosts for this session?",
                    "You control a separate Firefox window. Navi will not enter or inspect credentials. "
                    "Allow connections to the current public IP addresses of the listed names on port 443. "
                    "Firefox verifies TLS. Sites can share an address: this is not a per-site firewall. "
                    "Access ends on window close, workspace stop, or after 30 minutes. Cookies may remain in the private profile.\\n\\n" +
                    ", ".join(allowed), "Allow and open"):
                feedback.set_text("No browser opened. No network consent granted.")
                return
        if button is setup and not consent("Install the optional browser tools?",
                "Ask your Linux distribution to install the private display and browser packages. "
                "This may require administrator approval. It does not grant access to any website.",
                "Install optional tools"):
            feedback.set_text("Nothing was downloaded.")
            return
        generation+=1
        active_operation=button
        ticket=generation
        if button is manual: active_manual=True
        controls=(test,manual,setup,stop)
        for widget in controls:widget.set_sensitive(False)
        if button is manual:
            # Stop remains available while a person is using their own private
            # window. Stopping that profile makes the manual session exit.
            stop.set_sensitive(True)
        if button is stop: feedback.set_text("Stopping sandbox…")
        elif button is setup: feedback.set_text("Checking optional browser packages…")
        elif button is manual: feedback.set_text("Opening the separate browser. Close it when you are finished.")
        else: feedback.set_text("Checking the private browser…")
        def finish(text, did_stop):
            nonlocal active_manual, stopped, active_operation
            if button is manual: active_manual=False
            if closed or stopped: return
            if ticket!=generation:
                # A failed Stop can give control back to the still-running browser.
                # When that older browser later closes, unlock without hiding the Stop error.
                if button is manual and active_operation is manual:
                    active_operation=None
                    feedback.set_text(feedback.get_text()+" "+text)
                    for widget in controls: widget.set_sensitive(True)
                return
            active_operation=manual if active_manual else None
            if did_stop: stopped=True
            feedback.set_text(text)
            for widget in controls:
                widget.set_sensitive(not stopped and (not active_manual or widget is stop))

        def task():
            try:
                if button is stop:
                    reply=workspace("stop","default",timeout=5)
                    if reply.get("ok") is not True:
                        raise RuntimeError("Stop request was not acknowledged.")
                    deadline=time.monotonic()+5
                    while time.monotonic()<deadline:
                        state=workspace("status","default",timeout=2)
                        if state.get("name")=="default" and state.get("mode")=="sandbox" and state.get("ready") is False:
                            break
                        time.sleep(.1)
                    else:raise RuntimeError("The private station has not confirmed Stop yet.")
                    text="The private station is no longer responding. Your profile was kept."
                elif button is manual:
                    def show_open():
                        if ticket == generation and not stopped and not closed:
                            feedback.set_text("The separate Firefox window is open. You control it; close it when finished.")
                        return False
                    text=open_manual(allowed, True, opened=lambda: GLib.idle_add(show_open))
                elif button is setup:
                    reply=workspace("setup","--browser","--yes",timeout=620)
                    if reply.get("ready") is not True:
                        raise RuntimeError(reply.get("reason") or "Optional setup did not finish.")
                    text="Setup completed. Open private browser to choose permitted hosts."
                else:
                    text=verified_practice(workspace("practice","default",timeout=45))
            except Exception as exc:
                GLib.idle_add(finish,"Not verified: "+str(exc),False)
                return
            GLib.idle_add(finish,text,button is stop)
        threading.Thread(target=task,daemon=True).start()
    for button in (test,manual,setup,stop):button.connect("clicked",choose)
    def closing(*unused):
        if active_manual:
            feedback.set_text("Close the separate Firefox window or select Stop sandbox before closing this window.")
            return True
        if active_operation is not None:
            feedback.set_text("The requested operation is still in progress. Finish or cancel any package prompt before closing.")
            return True
        return False
    def destroyed(*unused):
        nonlocal closed
        closed=True
        Gtk.main_quit()
    screen.connect("delete-event",closing)
    screen.connect("destroy",destroyed)
    screen.show_all(); Gtk.main()


if __name__=="__main__":
    try: main()
    except (RuntimeError,OSError) as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(1)
