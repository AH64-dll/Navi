# Navi Mini for hosts without KVM

Mini runs one Python program per boot under QEMU software emulation. It boots an independent Linux kernel and a RAM filesystem with a small Python runtime. It does not boot T3 OS, run desktop applications, provide a GPU, sign in to providers or call a model. T3 commands retain their hardware requirements. Navi never switches a T3 task to Mini automatically.

## In the current cloud session

The launcher at `/workspace/navi` is shorthand for `navid vm`. The runtime is already prepared here. Use one of the following workflows.

~~~bash
/workspace/navi doctor
/workspace/navi mini --confirm < program.py
~~~

For handoff, enter the same task ID printed by enqueue in each later command.

~~~bash
/workspace/navi enqueue --kind python < program.py
/workspace/navi queue
/workspace/navi queue --task ID
/workspace/navi mini --task ID --confirm
/workspace/navi list
/workspace/navi inbox
~~~

The optional Tk dashboard can dispatch a reviewed queue ID and request an emergency stop. The CLI works without a display. Run `/workspace/navi stop-mini` from another terminal to stop the worker. Use `/workspace/navi recover-mini` after an interrupted session to reconcile its ledger. Failed or uncertain tasks require review. Check the JSON receipt's exit value, output, elapsed_ms and artifact path. A Python error can still produce a valid receipt.

## Another Linux machine

The portable release contains Navi and the image builder. It excludes system packages, the kernel, the generated RAM filesystem and user data. Use an x86-64 Debian-compatible host with QEMU system x86 including seccomp and SeaBIOS, a readable, trusted distro kernel with built-in serial console and initramfs support, distro CPython 3.11–3.14 in /usr/bin, and ldd. Choose a kernel you trust and verify its source. The kernel file is copied into your private runtime. Use an ordinary user account.

~~~bash
./bin/navid vm prepare-mini --kernel /path/to/vmlinuz --confirm
./bin/navid vm doctor
./bin/navid vm mini --confirm < program.py
~~~

Look for mini.ready. Top-level ready describes the T3 backend. Rebuild Mini after a kernel, distro library, Python or guest initialization update. The current session uses the Debian 13 cloud kernel 6.12.117, CPython 3.13.5 and QEMU 10.0.13.

## Scope and limits

- Mini admits up to two guests in separate [worker slots](ORCHESTRATION.md). Each uses one virtual CPU and 384 MiB guest RAM. Allow at least 768 MiB available memory and 128 MiB free space after setup.
- A new read-only program and writable temporary directory live inside the guest. The Python child runs as UID 65534 with no new privileges, a 128 MiB address space limit, a 15 second CPU limit and a 22 second guest timeout. QEMU has a 65 second host deadline. Input is capped at 64 KiB. Combined output is limited to 32 KiB. Keep the program self-contained.
- No network adapter, persistent guest disk, host mount or interactive shell is attached. This is a development backend for reviewed programs. The guest can report incorrect results. Never rely on it for hostile code or secrets.
- Queue contents, local artifacts and receipts can contain sensitive material. Review tasks before dispatch and avoid printing secrets. The host compares the receipt's job and session IDs with the request. These checks do not attest to the guest's integrity.
- The cloud session completed a queued source inventory in 10.286 seconds. That observation includes guest startup and shutdown and is workload-specific. No regression suite was run for this release.
