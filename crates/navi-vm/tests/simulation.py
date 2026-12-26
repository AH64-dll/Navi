def simulation():
    events = []

    def add(job, kind, n, reason):
        events.extend(
            {"id": f"e{len(events) + 1}", "job": job, "kind": kind, "reason": reason}
            for _ in range(n)
        )

    for job, kind, n, reason in [
        ("job-1", "heartbeat", 500, "alive"),
        ("job-2", "heartbeat", 500, "alive"),
        ("job-1", "verified_done", 10, "verified"),
        ("job-2", "verified_done", 10, "verified"),
        ("job-1", "unknown_failure", 5, "timeout"),
        ("job-2", "unknown_failure", 5, "timeout"),
        ("job-1", "approval", 1, "human approved"),
    ]:
        add(job, kind, n, reason)
    return events


def summary(events):
    by_action, seen, duplicates = {}, set(), 0
    for e in events:
        eid = e.get("id")
        if eid is not None and eid in seen:
            duplicates += 1
            continue
        if eid is not None:
            seen.add(eid)
        a = e.get("action") or e.get("kind")
        a = a if isinstance(a, str) and a else "unknown"
        by_action[a] = by_action.get(a, 0) + 1
    total = sum(by_action.values())
    planner = by_action.get("planner", 0)
    return {
        "by_action": by_action,
        "total": total,
        "planner_calls": planner,
        "routed_without_model": total - planner,
        "duplicates": duplicates,
    }
