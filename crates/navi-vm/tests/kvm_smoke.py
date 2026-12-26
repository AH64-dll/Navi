"""Optional Fedora live KVM/vsock check. No disks, mounts, IP or account data."""

import lzma
import os
from pathlib import Path
import secrets
import socket
import stat
import subprocess
import tempfile

from mini_image import entry

GUEST = """#!/usr/bin/python3 -I
import ctypes, socket, os, time, traceback
libc = ctypes.CDLL(None, use_errno=True)
try:
    assert os.getpid() == 1
    for i in range(COUNT):
        data = open('/mod%d' % i,'rb').read()
        if libc.init_module(data, len(data), b''):
            raise OSError(ctypes.get_errno(), 'init_module')
    time.sleep(.5)
    with socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM) as client:
        client.settimeout(6)
        client.connect((2, PORT))
        client.sendall(TOKEN)
        assert client.recv(2) == b'ok'
    print('NAVI_VSOCK_OK', flush=True)
except BaseException:
    traceback.print_exc()
finally:
    libc.reboot(0x4321FEDC)
    while True: time.sleep(1)
"""


def main():
    runtime = Path.home() / ".local/share/navi/mini"
    if (runtime / "vmlinuz").read_bytes() != Path(
        "/boot/vmlinuz-" + os.uname().release
    ).read_bytes():
        raise SystemExit("Prepare Mini with the running Fedora kernel first")
    modules = subprocess.check_output(
        ["modprobe", "--show-depends", "vmw_vsock_virtio_transport"], text=True
    ).splitlines()
    cid = 10000 + secrets.randbelow(50000)
    token = secrets.token_hex(16).encode()
    with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_VSOCK) as server:
        server.bind((socket.VMADDR_CID_ANY, socket.VMADDR_PORT_ANY))
        server.listen(1)
        server.settimeout(18)
        init = (
            GUEST.replace("COUNT", str(len(modules)))
            .replace("PORT", str(server.getsockname()[1]))
            .replace("TOKEN", repr(token))
        )
        image = Path(tmp) / "boot"
        with image.open("wb") as f:
            f.write((runtime / "base.cpio").read_bytes())
            f.write(b"\0" * (-f.tell() % 4))
            for i, line in enumerate(modules):
                op, path, *_ = line.split()
                assert op == "insmod" and path.endswith(".ko.xz")
                f.write(entry(f"mod{i}", lzma.decompress(Path(path).read_bytes())))
            f.write(entry("probe", init.encode(), stat.S_IFREG | 0o555))
            f.write(entry("TRAILER!!!", mode=0))
        cmd = [
            "qemu-system-x86_64",
            "-enable-kvm",
            "-cpu",
            "host",
            "-m",
            "512M",
            "-nodefaults",
            "-no-user-config",
            "-display",
            "none",
            "-nic",
            "none",
            "-serial",
            "stdio",
            "-monitor",
            "none",
            "-no-reboot",
            "-sandbox",
            "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
            "-device",
            f"vhost-vsock-pci,guest-cid={cid}",
            "-kernel",
            str(runtime / "vmlinuz"),
            "-initrd",
            str(image),
            "-append",
            "console=ttyS0 quiet panic=1 rdinit=/probe",
        ]
        with (
            tempfile.TemporaryFile() as log,
            subprocess.Popen(cmd, stdout=log, stderr=log) as child,
        ):
            try:
                conn, peer = server.accept()
                with conn:
                    conn.settimeout(4)
                    assert (
                        peer[0] == cid and conn.makefile("rb").read(len(token)) == token
                    )
                    conn.sendall(b"ok")
                assert child.wait(timeout=8) == 0
                log.seek(0)
                assert b"NAVI_VSOCK_OK" in log.read()
            except BaseException:
                child.kill()
                child.wait()
                log.seek(0)
                print(log.read()[-1400:].decode(errors="replace"))
                raise
    print("PASS diskless KVM guest and bidirectional vsock")


if __name__ == "__main__":
    main()
