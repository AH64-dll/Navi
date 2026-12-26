# Station and guest handoff

Use a personal Station with a registered project. To bind a reviewed program to that project, replace PROJECT and TASK with the exact identifiers.

```sh
navid vm enqueue --kind python --project-id PROJECT < program.py
navid vm queue --task TASK
navid vm mini --task TASK --confirm
navid vm sync-pending
```

The queue checks the project before accepting work. Omit --project-id for a standalone assignment. The same binding works with T3 fixture and text assignments using dispatch. Only Mini was exercised on a live guest here.

After a linked assignment completes or needs review, Station creates a zero-weight review task. The identifier is tsk-vm- followed by the assignment ID. The handoff includes only project ID, assignment ID and outcome. Check the local receipt, exit status and artifact before accepting any claim. No output goes to an agent automatically. If Station was offline, use Sync Station in the dashboard or run sync-pending after restarting it. Each batch processes up to --count entries. Use navid vm sync --task TASK for an individual retry. Both paths preserve existing task edits. Recover interrupted guest sessions before syncing. A retry never executes a job.

## Two Mini guests

The default worker is slot 1. Add --slot 2 to mini, stop-mini or recover-mini to select the second. The dashboard selector applies to Run Mini and Stop Mini. Each worker has a separate lock and recovery marker. Image preparation needs both locks. The second concurrent launch requires at least two logical CPUs, 1536 MiB available memory and 256 MiB free storage. These are admission checks. Each guest still uses one CPU and 384 MiB. Keep T3 work single-guest.

## Pi

For Pi 0.87.1 set NAVI_PI_CLI=0.87.1 before launching Station or the Pi worker. This version lacks the native MCP switch and uses --no-approve to ignore project resources. Tools, extensions, skills and context discovery remain disabled. Other installations default to --no-mcp. The loopback test detects 0.87.1 in a temporary profile.

## Local draft review

Use navid drafts list and navid drafts review ID from a private terminal. Review the complete message, including recipients and headers. To export exactly those bytes, run navid drafts export ID --confirm DIGEST FILE.eml with the displayed SHA-256 digest and a new filename. Existing files and changed drafts are rejected. The file contains private plaintext. Export does not open a mail client, authenticate, or send. The digest binds the export to content and does not prove a person read it.

## Qualification still required

The local tests exercise Fedora Mini boots, independent worker cancellation, Station restart, Pi with a synthetic model, local relay restarts and browser profiles. They do not establish production readiness. Open work includes the pinned T3 OS installation and live guest service over vsock, real provider and billing reconciliation, GPU scheduling, external relay connectivity, account-backed workflows, autonomous cross-runtime delegation, hostile workload isolation and multi-day reliability. See T3OS.md for hardware and deployment limits.
