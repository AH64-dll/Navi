# Station and guest handoff

Use a personal Station with a registered project. To bind a reviewed program to that project, replace PROJECT and TASK with the exact identifiers.

```sh
navid vm enqueue --kind python --project-id PROJECT < program.py
navid vm queue --task TASK
navid vm mini --task TASK --confirm
navid vm sync-pending
```

The queue checks the project before accepting work. Omit --project-id for a standalone assignment. The same binding works with T3 fixture and text assignments using dispatch. The Mini link and a standalone T3 browser assignment ran on real guests.

After a linked assignment completes or needs review, Station creates a zero-weight review task. The identifier is tsk-vm- followed by the assignment ID. The handoff includes only project ID, assignment ID and outcome. Check the local receipt, exit status and artifact before accepting any claim. No output goes to an agent automatically. If Station was offline, use Sync Station in the dashboard or run sync-pending after restarting it. Each batch processes up to --count entries. Use navid vm sync --task TASK for an individual retry. Both paths preserve existing task edits. Recover interrupted guest sessions before syncing. A retry never executes a job.

## Two Mini guests

The default worker is slot 1. Add --slot 2 to mini, stop-mini or recover-mini to select the second. The dashboard selector applies to Run Mini and Stop Mini. Each worker has a separate lock and recovery marker. Image preparation needs both locks. The second concurrent launch requires two CPU slots after applying affinity and inherited cgroup quotas, 1536 MiB available memory and 256 MiB free on both the runtime and queue volumes. A shared lock covers admission across different queue directories. When admission is busy, the task stays queued. These are admission checks. Each guest still uses one CPU and 384 MiB. Keep T3 work single-guest.

On Linux with Python support for `FICLONE`, Mini clones the base initramfs into a private file before appending the request. Filesystems without clone support use a regular copy. Storage errors abort preparation.

To test separate Mini queues with an existing prepared runtime, run these commands from the repository root. Each uses disposable state and a synthetic workload. Under the one-CPU quota the second task must stay queued until a later explicit dispatch.

```sh
systemd-run --user --scope -p CPUQuota=100% python3 -B scripts/qa-navi/mini-e2e.py target/debug/navid --concurrent
systemd-run --user --scope -p CPUQuota=200% python3 -B scripts/qa-navi/mini-e2e.py target/debug/navid --concurrent
```

## Pi

For Pi 0.87.1 set NAVI_PI_CLI=0.87.1 before launching Station or the Pi worker. This version lacks the native MCP switch and uses --no-approve to ignore project resources. Tools, extensions, skills and context discovery remain disabled. Other installations default to --no-mcp. The loopback test detects 0.87.1 in a temporary profile.

## Local draft review

Use navid drafts list and navid drafts review ID from a private terminal. Review the complete message, including recipients and headers. To export exactly those bytes, run navid drafts export ID --confirm DIGEST FILE.eml with the displayed SHA-256 digest and a new filename. Existing files and changed drafts are rejected. The file contains private plaintext. Export does not open a mail client, authenticate, or send. The digest binds the export to content and does not prove a person read it.

## Reviewed batches and host GPU inference

Review each queued assignment with `navid vm queue --task ID`. A batch takes up to 32 distinct IDs and runs only that list, in order. A failure stops the batch. Check the queue before selecting any remaining work. There is no automatic replay or forwarding of a worker's output to another worker.

```sh
navid vm batch --task TEXT_ID --task PYTHON_ID --task FIXTURE_ID --model /absolute/path/to/trusted.gguf --confirm
```

Python runs in Mini. The browser fixture starts a fresh offline T3 overlay, waits 45 seconds and checks the boot identity before dispatch, stop and reset. The batch discards only a successful fixture overlay. It retains failed overlays for inspection. Automatic T3 boots and dispatches stop if the host's ten-second I/O pressure exceeds 10 percent or cannot be measured. This check cannot detect every storage fault.

Text in a batch runs on the **host** using the specified local model. Use only trusted GGUF files. A standalone job uses `navid vm local --task TEXT_ID --model FILE --confirm`. This is raw text completion, with no chat template, tools or paid provider. Maximum input is 1536 UTF-8 bytes and generation is bounded to 128 tokens and 120 seconds. Read completion.txt in the reported session before using any output. An exit with text says nothing about factual accuracy.

This backend expects the Navi llama.cpp b11540 installation under ~/.local/share/navi/runtime/llama-b11540/llama-b11540 and an NVIDIA Vulkan device. It admits one cooperating local job per user, across storage roots. Admission requires available host memory exceeding model size by 4 GiB, at least 1 GiB of extra reported device memory and low host pressure. It requests 12 GPU layers. These checks do not reserve memory against other applications. Pause also cancels active local generation. If the supervisor was killed, use `navid vm recover-local --task ID --confirm` to mark the interrupted assignment for review.

## Offline checks

Use `navid vm runtimes` to check local executable metadata. After reviewing the installation, `navid vm runtimes --confirm` accepts a new baseline. Doctor also reports later changes in path, size, modification time or inode. This does not query upstream releases or validate signatures.

Use `navid vm telemetry` (or Telemetry in the dashboard) for a read-only snapshot of host memory, 10-second Linux PSI averages, power supply / battery sensors and NVIDIA GPU memory, power, utilization and temperature.

Pipe one planner-only UTC day of provider totals — or a JSON array of 1 to 366 unique UTC daily objects — to `navid vm reconcile`. Use the same cost unit as the provider's step records. Example synthetic input follows.

```json
{"date":"2026-12-25","requests":2,"tokens":30,"cost":"0.30"}
```

The report subtracts local totals from provider totals (per day and summed across multi-day arrays). Missing costs, unknown usage, pending attempts and reservation discrepancies produce an incomplete result. Cost is recorded only when supplied as a numeric step cost. No statement is saved. Matching aggregates cannot verify individual charges or subscription deductions.

## Live checks on Fedora

A local Qwen 3.5 4B Q4_K_M completion used the NVIDIA RTX 4050 through Vulkan. Pausing during a separate run stopped generation and left the job for review. A two-job batch on internal storage completed local text and Mini Python, returning Paris and 56 for the synthetic prompts. On the external volume (DATA), a full three-job reviewed batch (`text` on RTX 4050, `python` in Mini as UID 65534, and `fixture` in an offline T3 OS Blood Browser guest) completed end-to-end in 68 seconds with zero new storage errors and clean overlay removal, followed by a two-boot `offline_soak.py` run (31.65s and 31.48s) and slot 0 of the 48-hour hourly reliability service (46.12s), all returning byte-identical 640 × 360 PNGs (`15fa982aa6856d0d…`). Local GPU failures and recovered Mini, T3 and local jobs notify Station when linked to a project and record an inbox notice. Protocol-level streamed cancellation (`session/cancel` for OpenCode ACP and `turn/interrupt` for Codex app-server) passed against synthetic agent doubles. The next hourly check stopped the pilot after detecting a storage change or error. The host later reported an ext4 emergency read-only mount. Multi-day reliability remains unverified.

## Checking GPU contention

From crates/navi-vm, run the following with a trusted model. The check creates two temporary queues and observes the shared lock during inference. It waits up to a minute for headroom per job while the job is still queued. The regular dispatch command leaves retry decisions to the owner.

```sh
PYTHONPATH=python python3 -B tests/gpu_contention.py --model /absolute/path/to/trusted.gguf --confirm
```

The two-process test passed both with a synthetic executable and on the live host (RTX 4050 with Qwen 3.5 4B Q4_K_M, observing 46 busy-lock checks while the first job ran and then completing the second profile's job sequentially with no duplicate execution). Earlier under tight VRAM, the second job was refused cleanly and left queued.

## Qualification still required

The local tests exercise Fedora Mini boots, independent worker cancellation, Station restart, Pi with a synthetic model, local relay restarts, native Bubblewrap Firefox sandboxing, live sequential two-profile GPU contention and Blood Browser profiles. They do not establish production readiness. Open work includes real provider and billing reconciliation, sustained multi-workload GPU contention, connectivity across independent networks, account-backed workflows, delegation beyond reviewed batches, hostile workload isolation and multi-day reliability on stable storage. See T3OS.md for hardware and deployment limits.
