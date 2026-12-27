# Navi VM for T3 OS — Linux pilot

**Offline pilot verified on one Fedora host.** T3 OS Alpha 0.0.5 at 64f8339 installed in a 64 GiB file-backed QEMU/KVM disk. First boot completed. Nine offline boots (five initial pilot cycles plus a full three-job reviewed batch, a two-boot `offline_soak.py` run in 31.65s / 31.48s, and slot 0 of the 48-hour hourly reliability pilot in 46.12s) returned identical 640 × 360 Blood Browser screenshots (`15fa982aa6856d0d…`) through the authenticated vsock service. The first used a reviewed assignment; the fifth used virtio-mem. All retained their receipts after reset with clean overlay removal. The hourly test stopped at the next slot on December 27 after detecting a storage change or error. Only short runs on a fixed local page passed.

### December 27 reliability restart

After DATA remounted read-write, the volume UUID matched, ext4 reported zero
errors and `qemu-img check` found no base image errors. A stale local xorriso
installation failed to load its shared library in the isolated ISO build.
The pilot switched to Fedora’s genisoimage after resetting the unused overlay.
The installed VM doctor reported ready. A new run began at 12:35 Cairo time.
Slot 0 passed in 45.98 seconds with the expected Blood Browser screenshot digest
and no leftover overlay. The earlier run and the failed ISO attempt have
separate logs. This first result does not establish multi-day reliability.

## Linux host checks

The system check reports VM and home volume capacity separately in `storage`. The VM check uses `vm_free_bytes` and reports `vm_shortfall_bytes` against the 64 GiB requirement. An unavailable reading is null. Home space is informational when the guest runs on another volume.

Run `navid vm doctor` with the intended private `NAVI_VM_ROOT`. The storage check uses the Linux mount ID, detects emergency read-only mounts and refuses ext4 volumes with a nonzero error count. Free space is checked separately. Keep the volume offline for VM work until storage faults have been investigated. These checks cannot predict disconnects.

The memory budget uses the smallest remaining allowance across the process’s cgroup v2 hierarchy and the host’s available memory. Guest CPU defaults follow the process affinity mask and inherited cgroup v2 CPU quotas up to four vCPUs. Fractional quotas round down to whole worker slots, with a minimum of one. The kernel still enforces fractional bandwidth. These checks do not reserve resources.

The dashboard uses Tk. If the system interpreter lacks Tk, Navi checks for an existing uv-managed Python 3.11+ with Tk offline. On Fedora the system package is `python3-tkinter`. The dashboard waits for worker notifications through a pipe while idle.

This branch adds a T3 OS guest backend alongside the original Station workspace. It is an engineering pilot. The host UI and on-device model logins still need qualification on real hardware. No ISO, personal profile, account secrets or existing virtual disks are included.

## First checks

Use the prebuilt archive on x86-64 Linux with glibc 2.39 or newer, Python 3.11+, OpenSSL 3, KVM, the QEMU user session for libvirt, virsh, qemu-img, qemu-system-x86_64, virtio-vsock and an ISO builder. Navi checks for `xorriso`, `genisoimage`, `mkisofs` and then `pycdlib` in that order. Executable candidates must answer `-version` within two seconds in the same isolated environment used to create images. `navid vm doctor` reports the selected builder. Tk and virt-viewer are optional. A source build uses `bash scripts/build-linux.sh` and `./target/dist/navid`. Run from the extracted directory.

~~~sh
sha256sum --quiet -c SHA256SUMS
./bin/navid vm doctor
./bin/navid vm providers
./bin/navid vm dashboard
~~~

The dashboard is optional. It runs local checks, lists jobs, sends a browser test and offers an independent VM stop. Hosting requires access to /dev/kvm and /dev/vhost-vsock, a working qemu:///session, 12 GiB available and at least 64 GiB of free disk. Reserve extra physical storage for overlays, installation media and results. If checks fail, the launcher refuses VM creation. Do not weaken machine security controls to force a pass. No VM is started by installation.

## Separate guest storage

To keep the queue, policy, ledger and guest disks together on another volume, create an empty directory with mode 0700 and export NAVI_VM_ROOT with its absolute path before using navid vm. Use the same setting for all commands and the dashboard. Each root has independent pause and budget state. A missing path, symlink or directory accessible by other users is rejected. Mini runtime images remain in the personal profile.

## Provision one test machine

1. Review the [pinned T3 OS setup](https://github.com/pingdotgg/t3os/blob/64f8339fbc3339f6f07db2ece8818860bf2983a2/docs/setup-by-hand.md#try-it-in-a-virtual-machine) at 64f8339. Build the x86-64 installer ISO for a dedicated test identity with console access. Stop before any USB or physical disk steps. This unattended installer can erase disks. Never use actual block devices. Avoid copying subscriptions, personal passwords, cloud credentials and SSH private keys into the guest. Treat the installer as secret.
2. Run `./bin/navid vm install --iso /absolute/path/to/t3os.iso --allow-network`. Navi creates a dedicated 64 GiB sparse disk, 4 vCPUs, 8 GiB of RAM and a transient Q35 KVM domain. During installation and configuration only, libvirt selects a private local SPICE socket. Use the UUID returned by the command with `virt-viewer --connect qemu:///session UUID`. The guest has outbound user-mode networking during these phases. This may include host and LAN access. Use a dedicated test machine and filtered network. Never enable this networking for untrusted work.
3. Follow T3 OS installation progress. The installer domain exits on reboot and retains its disk. If prompted to remove media first, eject the virtual CD and continue the reboot. Wait for `./bin/navid vm status` to report no running domain. Run `./bin/navid vm configure --allow-network` to boot the disk with the Navi setup CD. Complete T3 OS first boot. In the **guest only**, inspect the setup files, then run the following commands.

~~~sh
sudo mkdir -p /mnt/navi
sudo mount -o ro,nosuid,nodev,noexec /dev/disk/by-label/NAVISETUP /mnt/navi
sudo bash /mnt/navi/setup.sh
~~~

4. Check `sudo -Hu naviworker blood-browser version`. Setup downloads the Linux x64 release of Blood Browser 0.1.3 and verifies the compressed file against a pinned SHA-256 digest before installation. The worker renders literal HTML with the CLI. It has no Chrome fallback. T3 OS may separately install Chrome for its own desktop. The seed service is expected to run on the next boot with a different CD. Do not store model keys in this base image. Shut down cleanly. On the host, run `./bin/navid vm seal --confirm` only after checking the installation. Sealing checks qcow2 consistency and makes the base read-only. It cannot establish that the guest is trustworthy.
5. Run `./bin/navid vm start` for an offline disposable overlay. After the guest boots, run `./bin/navid vm fixture`. The guest accepts one authenticated job per boot. The test renders a fixed page, checks the title, returns a screenshot and validates PNG structure on the host. This checks the artifact format, not the trustworthiness of guest claims. Review the saved screenshot. `./bin/navid vm list` shows job history without prompts.
6. `./bin/navid vm stop` forcibly stops only the current matching UUID and name. Unsaved guest work is lost. After stopping, use `./bin/navid vm recover` to mark interrupted attempts and `./bin/navid vm reset --confirm` to discard the current overlay and per-boot credentials. The base disk, results and private local job database remain. Back up anything important before reset. Start again for another isolated job.

## Assign work from the host

The host orchestrator can persist a task before a VM exists. No model is needed for the queue. The CLI and dashboard list IDs and states without goals. Queue inspection reads committed tasks without creating a database or reserving a write lock. While a worker claims a task, a reader may still see its last committed state. Dispatch checks ownership again inside the write transaction. To inspect a single queued goal locally, supply the exact ID returned by enqueue.

~~~sh
./bin/navid vm enqueue --kind fixture
./bin/navid vm queue
./bin/navid vm queue --task ID
~~~

After the guest has started and the task has been reviewed, use `./bin/navid vm dispatch --task ID --confirm`. To cancel before dispatch use `./bin/navid vm cancel --task ID --confirm`. For text, pipe the goal into `./bin/navid vm enqueue --kind text`. A guest provider may charge for text work. The host planning limit does not cover guest charges.

Only one job is admitted per disposable boot. The connection waits briefly for a listener before sending. Navi never automatically resends a claimed job. If interrupted, stop the guest and run `./bin/navid vm recover` before reset. Check the job ledger and artifacts for tasks marked review. Inspect effects before submitting any replacement. The queue allows 256 waiting tasks. Goals are stored locally until closure. Clearing the database field does not securely erase disk contents. New VM ledger entries retain task metadata without the goal.

## Pause and usage

Run `./bin/navid vm pause` to stop admitting new VM installations, configuration, starts, jobs and paid plans across sessions. In-flight operations may finish except for local GPU completions, which check pause during generation. Use `./bin/navid vm stop` for a forced shutdown of the owned guest, which can lose unsaved changes. Pause leaves the status, event router, reset and stop controls available. Resume with `./bin/navid vm resume`. The dashboard provides the same pause and resume commands.

Use `./bin/navid vm usage` to view today's UTC planner reservations, local attempts, successes, unresolved attempts and known tokens. A local attempt starts before provider setup and may fail before contacting the provider. An interrupted client can leave an unresolved record. Completed attempts without usable token counts are listed separately. The journal records no prompts and has no historical token data from earlier builds. The separate event database includes reasons, so keep them free of sensitive information. Guest calls and independent OpenCode sessions are outside this meter. For local runtime checks, reviewed batches and comparing a daily statement, see [orchestration](ORCHESTRATION.md). For actual charges use your provider statement.

## Model and event control

The paid planner requires OpenCode CLI and an owner-only Go profile. In this Cloud workspace the dedicated profile is already configured. A new machine must use its own provider-managed credentials. There is no subscription in the release. The `providers` command reports presence and file permissions only. No account verification happens on startup.

~~~sh
printf '%s\n' '{"id":"probe-1","job":"demo","kind":"heartbeat","reason":"alive"}' | ./bin/navid vm event
printf '%s\n' '{"id":"proposal-1","job":"demo","kind":"user_request","reason":"Suggest a first check"}' | ./bin/navid vm plan --confirm
~~~

Only the second example can use a paid turn. The planner uses the allowlisted opencode-go/deepseek-v4.1-flash model at max effort, tools denied and a fresh working directory. It returns a constrained suggestion. It has no permission to administer the host. The model receives the event kind and up to 256 bytes of reason. Keep sensitive material out of reasons. Treat the event interface as local only.

Use `vm event` for a single local report or `vm events` for a JSON array of up to 256 reports and 512 KiB. A batch shares a single database transaction. Each event needs string fields id, job, kind and reason. Reusing an ID with a different payload rejects the transaction. Progress updates stay local. Use `vm inbox --count 25` for recent completion, review and pending notices without prompts.

Local routing never reserves paid turns. To request planning for a pending report, pass the identical event to `vm plan --confirm`. A confirmed event can reserve at most once. Identical failure reports for the same job coalesce over five minutes and identical user requests over 30 seconds. Paid reservations default to 20 per UTC day and include failed attempts. Existing reservations from earlier builds still count for their UTC day. Use `vm budget --daily-limit 0` to disable the paid host planner or choose a cap up to 20. The cap is a request limit. Check the provider statement for charges.

Guest text work is disabled by default. It requires a separately authorized account inside a dedicated guest, a supported client executable for that guest user, and an explicit guest-local /etc/navi-worker.json profile with enable_text, provider and model. Never mount the host provider directory. Guest auth provisioning and network filtering are outside this pilot. The ACP driver requires an advertised model and rejects unsupported choices. Codex requests a read-only thread. Neither protocol guarantees that all provider-side behavior is sandboxed. Text results are checked for size and type only. Keep guest work offline until its data handling has been reviewed.

## What remains to qualify

- Long-running resource and power tests, desktop responsiveness, and qualification on additional hosts.
- Guest provider logins and production billing reconciliation, streamed cancellation, multi-VM concurrency, automatic update monitoring, GPU inference sharing, private mail approval and the full multi-day isolation pilot.
- Default networking is off. User-mode networking is an explicit opt-in and lacks destination-specific egress filtering. The distributed configuration is unsuitable for hostile workloads or sensitive accounts.
- The prior Anu and Agent Connector functionality remains separate. The original limitations in the [merge verification](VERIFICATION.md) still apply to live Cloudflare tunnels and native Bubblewrap sessions.

## Experimental resource control

On the Fedora pilot the monitor recovered from a busy management lock and withheld its admission hint during elevated storage pressure. It treats a missing sample or a ten-second Linux PSI average above 10 percent for CPU, memory or I/O as pressure. A skipped lock resets the healthy period. After 30 healthy seconds the guest grew from 8192 to 9216 MiB. A manual request to release the extra GiB succeeded. Guest MemTotal increased by 1048576 KiB and returned to its original value. The libvirt user session rejected CPU tuning, reported as cpu_weight_applied=false.

Use the fixed allocation for initial testing. On a separate test host with sufficient spare capacity, try `./bin/navid vm start --cpus 8 --extra-gib 4` and run `./bin/navid vm balance` in a second terminal. Stop the monitor with Ctrl+C. The guest continues running. The optional memory device requires virtio-mem support on both sides. The monitor samples every five seconds and requests at most 1 GiB per step after 30 healthy seconds of growth headroom. It retains a 4 GiB host reserve in the growth calculation, requests shrinkage under pressure and waits for outstanding requests. The reserve is a policy target. A busy guest may fail to release RAM. The monitor also requests lower CPU shares under pressure where supported. Its admission hint is advisory. CPU shares do not enforce a hard cap. No GPU passthrough is configured.

## Earlier test evidence for 884a5ab only

The previous Cloud build passed 760 Rust tests across the workspace including ignored tests and 22 Python VM tests. Five generated domain definitions passed libvirt 11.0.0 schema validation. The browser test used a local socket pair with mutual TLS. ISO tests read back the generated seed and setup files. Guest provider tests used doubles. A live host planner test used the paid OpenCode Go DeepSeek V4.1 Flash profile. The new usage journal matched the provider report of 829 tokens on a live planner turn. A Tk dashboard test exercised pause and resume under Xvfb. QEMU 10.0.13 wrote and read a sector in one disposable disk, verified a fresh overlay read zeroes and confirmed the base file checksum remained unchanged. No test ran an actual KVM guest here.

To repeat, build the dist binaries first. Provide Python 3.11+, pycdlib, Tk, Xvfb, qemu-img, qemu-io, Blood Browser on PATH and OpenSSL. Use a non-root account.
~~~sh
cargo test --workspace --locked -- --include-ignored
cd crates/navi-vm
PYTHONPATH=python python3 -B -m unittest discover -s tests -v
PYTHONPATH=python xvfb-run -a python3 -B tests/dashboard_smoke.py
PYTHONPATH=python xvfb-run -a python3 -B tests/dashboard_review.py
~~~

## Diskless transport check on Fedora

With Mini prepared from the running Fedora kernel, run the following from crates/navi-vm as an ordinary user.

```sh
PYTHONPATH=python python3 -B tests/kvm_smoke.py
```

This optional test loads the running kernel's XZ-compressed vsock modules into a disposable 512 MiB KVM guest and checks a bidirectional exchange with a random guest CID and challenge. It uses no virtual disk, IP network, accounts or host shares. The test passed on Fedora 44 with kernel 6.19.10-300.fc44.x86_64. It does not install T3 OS or qualify its service, credentials, or browser. The normal VM preflight now measures space at the guest storage directory or its nearest existing parent.

## Repeating the offline browser check

From crates/navi-vm, use the same private NAVI_VM_ROOT as the sealed test base and set NAVI_VM_BINARY to the absolute path of the built navi-vm. With no active overlay, run the following.

```sh
PYTHONPATH=python python3 -B tests/offline_soak.py --boots 2 --confirm
```

Each cycle checks libvirt for an offline domain, waits 45 seconds for startup, runs the fixed browser job and stops the matching boot. Successful cycles discard the writable overlay and per-boot credentials and retain a PNG. The runner reports its path, digest, UUID and elapsed seconds. The first successful screenshot sets the expected SHA-256 for subsequent boots. A changed screenshot, failed job or failed pre-reset storage check stops the run and leaves the overlay for inspection. After reset the runner rechecks the retained PNG against the original digest. Use the regular status, recover and reset commands after inspection. Pause prevents new jobs. Use --delay to tune startup time and --interval for seconds between cycles. A few successful cycles do not establish multi-day reliability.


The Fedora hourly pilot uses `offline_soak.hourly` with a host-specific volume check and the previously verified screenshot digest. It spaces attempts by one awake hour and counts suspend time toward the two-day deadline. It skips slots under memory or system pressure, never queues catch-up boots, and reports passed, skipped and missed slots separately. A storage failure ends the run. Inspect any unresolved overlay and restore healthy storage before starting a new run. Keep the previous results separate.

### Verify a Fedora hourly run

From the repository root, check a single run starting with its armed record.
Use the original private VM root on the healthy, mounted volume.

```sh
python3 -B crates/navi-vm/tests/verify_hourly.py "$RUN_LOG" "$NAVI_VM_ROOT"
```

The verifier checks slot order, time spacing, boot IDs, final totals and
each retained PNG against the pinned Blood Browser digest. It rejects
reused sessions and leftover guest media, including dangling symlinks.
An I/O error while checking for leftover media invalidates the evidence.
Clock corrections or sampling
delays beyond the five-second spacing tolerance require review.

Exit 0 requires a finished log with 48 verified passes. Exit 2 with a JSON
summary indicates an unfinished, stopped or partial run. Missing a final
record does not establish whether a process still runs. Check the service
separately with `systemctl --user status navi-hourly-offline`. An unresolved
slot means the log recorded a start without a pass. Inspect the current VM
state before deciding whether any recovery is needed. Exit 1 indicates
invalid or inaccessible evidence. Keep logs from separate attempts apart.
