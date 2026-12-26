import os


def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return ""


def _psi(path):
    try:
        line = next(l for l in _read(path).splitlines() if l.startswith("some "))
        tok = next(t for t in line.split() if t.startswith("avg10="))
        return float(tok[6:])
    except (StopIteration, ValueError):
        return None


def _int(path, default=-1):
    s = _read(path).strip()
    return int(s) if s.isdigit() else default


def _available_mib():
    for line in _read("/proc/meminfo").splitlines():
        if line.startswith("MemAvailable:"):
            try:
                return int(line.split()[1]) // 1024
            except (IndexError, ValueError):
                return 0
    return 0


def sample():
    mem, cpu = _psi("/proc/pressure/memory"), _psi("/proc/pressure/cpu")
    return {
        "available_mib": _available_mib(),
        "pressure": mem is None or cpu is None or max(mem, cpu) > 10.0,
        "cpu_count": os.cpu_count() or 0,
        "memory_current": _int("/sys/fs/cgroup/memory.current"),
        "memory_max": _int("/sys/fs/cgroup/memory.max"),
    }


def usable():
    current = sample()
    available = current["available_mib"]
    if current["memory_max"] >= 0:
        if current["memory_current"] < 0:
            return 0
        available = min(
            available,
            max(0, current["memory_max"] - current["memory_current"]) // 1048576,
        )
    return available
