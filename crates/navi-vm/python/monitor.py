import os


def _read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return ""


def _psi(path):
    try:
        line = next(row for row in _read(path).splitlines() if row.startswith("some "))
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
    pressure = [_psi(f"/proc/pressure/{kind}") for kind in ("memory", "cpu", "io")]
    return {
        "available_mib": _available_mib(),
        "pressure": any(value is None or value > 10.0 for value in pressure),
        "io_pressure_avg10": pressure[2],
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


def check_automated_io():
    pressure = _psi("/proc/pressure/io")
    if pressure is None or not 0 <= pressure <= 10:
        raise RuntimeError(
            "Storage pressure high or unknown. Inspect the host before automatic VM work."
        )
