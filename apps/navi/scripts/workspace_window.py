"""Keep the private X server bound to its owner; inspect only that server's window geometry."""

import ctypes as c
import errno
import os
from pathlib import Path
import signal
import stat
import sys
import time


class Attributes(c.Structure):
    _fields_ = [
        (k, c.c_int) for k in ("x", "y", "width", "height", "border", "depth")
    ] + [
        ("visual", c.c_void_p),
        ("root", c.c_ulong),
        ("klass", c.c_int),
        ("bit_gravity", c.c_int),
        ("win_gravity", c.c_int),
        ("backing_store", c.c_int),
        ("backing_planes", c.c_ulong),
        ("backing_pixel", c.c_ulong),
        ("save_under", c.c_int),
        ("colormap", c.c_ulong),
        ("map_installed", c.c_int),
        ("map_state", c.c_int),
        ("all_events", c.c_long),
        ("your_events", c.c_long),
        ("suppress", c.c_long),
        ("override", c.c_int),
        ("screen", c.c_void_p),
    ]


def visible_window(process):
    lib = c.CDLL("libX11.so.6")
    display, win, uin, pointer = c.c_void_p, c.c_ulong, c.c_uint, c.POINTER
    signatures = {
        "XOpenDisplay": (display, [c.c_char_p]),
        "XCloseDisplay": (c.c_int, [display]),
        "XDefaultRootWindow": (win, [display]),
        "XFree": (c.c_int, [c.c_void_p]),
        "XQueryTree": (
            c.c_int,
            [
                display,
                win,
                pointer(win),
                pointer(win),
                pointer(pointer(win)),
                pointer(uin),
            ],
        ),
        "XGetWindowAttributes": (c.c_int, [display, win, pointer(Attributes)]),
    }
    for k, (res, args) in signatures.items():
        fn = getattr(lib, k)
        fn.restype = res
        fn.argtypes = args
    # A transient window can disappear between enumeration and metadata lookup.
    cb = c.CFUNCTYPE(c.c_int, c.c_void_p, c.c_void_p)(lambda *_: 0)
    lib.XSetErrorHandler.argtypes = [c.c_void_p]
    lib.XSetErrorHandler.restype = c.c_void_p
    old_handler = lib.XSetErrorHandler(c.cast(cb, c.c_void_p))
    d = lib.XOpenDisplay(b":1")  # dedicated mount in the isolated guest
    if not d:
        lib.XSetErrorHandler(old_handler)
        return False
    try:
        root = lib.XDefaultRootWindow(d)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline and process.poll() is None:
            top, parent, children, n = win(), win(), pointer(win)(), uin()
            if lib.XQueryTree(
                d, root, c.byref(top), c.byref(parent), c.byref(children), c.byref(n)
            ):
                try:
                    for i in range(min(n.value, 256)):
                        a = Attributes()
                        if (
                            lib.XGetWindowAttributes(d, children[i], c.byref(a))
                            and a.map_state == 2
                            and a.width >= 300
                            and a.height >= 200
                        ):
                            return True
                finally:
                    if children:
                        lib.XFree(children)
            time.sleep(0.12)
        return False
    finally:
        lib.XCloseDisplay(d)
        lib.XSetErrorHandler(old_handler)


def start_parent_bound_display(expected_parent, executable, arguments):
    """Exec only a normal Xephyr that ends if its owning helper disappears."""
    path = Path(executable)
    if path not in (Path("/usr/bin/Xephyr"), Path("/bin/Xephyr")):
        raise ValueError("Expected the distro Xephyr executable.")
    target = path.resolve(strict=True)
    info = target.stat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0
            or info.st_mode & (stat.S_ISUID | stat.S_ISGID | 0o022)):
        raise ValueError("Refusing an untrusted nested-display executable.")
    try:
        capabilities = os.getxattr(target, "security.capability")
    except OSError as error:
        if error.errno not in (errno.ENODATA, errno.ENOTSUP):
            raise
    else:
        if capabilities:
            raise ValueError("Refusing a privileged nested-display executable.")
    # A privileged exec can clear PDEATHSIG, hence the checks above. Set the
    # lifetime binding before verifying the parent to cover creation races.
    libc = c.CDLL(None, use_errno=True)
    parent_death_signal = 1  # Linux PR_SET_PDEATHSIG
    if libc.prctl(parent_death_signal, c.c_ulong(signal.SIGTERM), c.c_ulong(0), c.c_ulong(0), c.c_ulong(0)) != 0:
        error = c.get_errno()
        raise OSError(error, os.strerror(error))
    if os.getppid() != expected_parent:
        raise RuntimeError("Private browser owner exited before display startup.")
    os.execv(str(path), [str(path), *arguments])


if __name__ == "__main__":
    start_parent_bound_display(int(sys.argv[1]), sys.argv[2], sys.argv[3:])
