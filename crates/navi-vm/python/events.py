import hashlib

_ALLOWED_KINDS = frozenset({"heartbeat", "verified_done", "unknown_failure"})


def record(job_id, idx, kind, reason):
    if kind not in _ALLOWED_KINDS:
        raise ValueError("unsupported kind")
    key = f"{job_id}\x00{idx}".encode("utf-8")
    eid = "evt_" + hashlib.sha256(key).hexdigest()[:40]
    return {"id": eid, "job": job_id, "kind": kind, "reason": reason}
