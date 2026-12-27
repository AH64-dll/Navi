import os
from pathlib import Path
import shutil
import subprocess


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
        value = float(tok[6:])
        return value if 0 <= value <= 100 else None
    except (StopIteration, ValueError):
        return None


def _int(path, default=-1):
    s = _read(path).strip()
    return int(s) if s.isdigit() else default


def _meminfo_mib(prefix):
    for line in _read("/proc/meminfo").splitlines():
        if line.startswith(prefix):
            try:
                return int(line.split()[1]) // 1024
            except (IndexError, ValueError):
                return 0
    return 0


def _available_mib():
    return _meminfo_mib("MemAvailable:")


def _cgroups():
    """Walk from the current cgroup to the visible v2 mount root."""
    root = Path("/sys/fs/cgroup")
    group = next(
        (
            row[3:]
            for row in _read("/proc/self/cgroup").splitlines()
            if row.startswith("0::/")
        ),
        "/",
    )
    if ".." in group.split("/"):
        return ()
    directory = root / group.lstrip("/")
    groups = [directory]
    while directory != root:
        directory = directory.parent
        groups.append(directory)
    return groups


def _memory_limit(groups):
    """Return the limit/current pair with least remaining space."""
    if not groups:
        return 0, 0
    best = (-1, -1)
    for directory in groups:
        raw = _read(directory / "memory.max").strip()
        if raw and raw != "max":
            current = _int(directory / "memory.current")
            if not raw.isdigit() or current < 0:
                return 0, 0
            limit = int(raw)
            if best[0] < 0 or limit - current < best[0] - best[1]:
                best = limit, current
    return best if best[0] >= 0 else (-1, _int(groups[0] / "memory.current"))


def cpu_count(groups=None):
    """Whole worker slots within affinity and inherited CPU bandwidth."""
    try:
        slots = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        slots = os.cpu_count() or 1
    if groups is None:
        groups = _cgroups()
    if not groups:
        return 1
    for directory in groups:
        fields = _read(directory / "cpu.max").split()
        if not fields or fields[0] == "max":
            continue
        if (
            len(fields) != 2
            or not all(v.isdigit() for v in fields)
            or not int(fields[1])
        ):
            return 1
        slots = min(slots, int(fields[0]) // int(fields[1]))
        if slots <= 1:
            return 1
    return max(1, slots)


def sample():
    groups = _cgroups()
    limit, current = _memory_limit(groups)
    pressure = [_psi(f"/proc/pressure/{kind}") for kind in ("memory", "cpu", "io")]
    return {
        "available_mib": _available_mib(),
        "pressure": any(value is None or not 0 <= value <= 10.0 for value in pressure),
        "io_pressure_avg10": pressure[2],
        "psi_avg10": dict(zip(("memory", "cpu", "io"), pressure)),
        "cpu_count": cpu_count(groups),
        "memory_current": current,
        "memory_max": limit,
    }


def usable(current=None):
    if current is None:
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


def _power_sensors():
    base = Path("/sys/class/power_supply")
    if not base.is_dir():
        return None
    ac_online = None
    battery = None
    for entry in sorted(base.iterdir()):
        kind = _read(entry / "type").strip()
        if kind == "Mains":
            raw = _read(entry / "online").strip()
            if raw in ("0", "1"):
                ac_online = raw == "1"
        elif kind == "Battery" and battery is None:
            status = _read(entry / "status").strip() or None
            cap = _int(entry / "capacity", -1)
            power_uw = _int(entry / "power_now", -1)
            battery = {
                "name": entry.name,
                "status": status,
                "capacity_pct": cap if cap >= 0 else None,
                "power_w": round(power_uw / 1_000_000, 3) if power_uw >= 0 else None,
            }
    if ac_online is None and battery is None:
        return None
    return {"ac_online": ac_online, "battery": battery}


def _float(raw):
    try:
        return float(raw.strip())
    except ValueError:
        return None


def _nvidia_gpus():
    exe = shutil.which("nvidia-smi")
    if not exe:
        return []
    try:
        out = subprocess.run(
            [
                exe,
                "--query-gpu=name,power.draw,memory.used,memory.free,memory.total,utilization.gpu,temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=3,
            check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    gpus = []
    for line in out.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) != 7:
            continue
        gpus.append(
            {
                "name": parts[0],
                "power_w": _float(parts[1]),
                "memory_used_mib": _float(parts[2]),
                "memory_free_mib": _float(parts[3]),
                "memory_total_mib": _float(parts[4]),
                "utilization_pct": _float(parts[5]),
                "temperature_c": _float(parts[6]),
            }
        )
    return gpus


def telemetry():
    """Read-only host resource, PSI, power-supply and GPU telemetry snapshot."""
    stats = sample()
    try:
        load_1m = round(os.getloadavg()[0], 2)
    except OSError:
        load_1m = None
    return {
        "available_mib": stats["available_mib"],
        "usable_mib": usable(stats),
        "total_mib": _meminfo_mib("MemTotal:"),
        "pressure": stats["pressure"],
        "psi_avg10": stats["psi_avg10"],
        "cpu_count": stats["cpu_count"],
        "loadavg_1m": load_1m,
        "power": _power_sensors(),
        "gpus": _nvidia_gpus(),
    }
