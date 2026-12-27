import xml.etree.ElementTree as ET


def elastic(tree, extra_mib):
    base, extra = 8192 * 1024, int(extra_mib) * 1024
    mm = tree.find("maxMemory")
    if mm is None:
        mm = ET.Element("maxMemory")
        tree.insert(list(tree).index(tree.find("memory")), mm)
    mm.attrib.update(slots="1", unit="KiB")
    mm.text = str(base + extra)

    cpu = tree.find("cpu")
    for n in cpu.findall("numa"):
        cpu.remove(n)
    ET.SubElement(
        ET.SubElement(cpu, "numa"),
        "cell",
        id="0",
        cpus=f"0-{int(tree.findtext('vcpu')) - 1}",
        memory=str(base),
        unit="KiB",
    )

    dev = tree.find("devices")
    for m in list(dev.findall("memory")):
        if m.get("model") == "virtio-mem":
            dev.remove(m)
    m = ET.SubElement(dev, "memory", model="virtio-mem")
    t = ET.SubElement(m, "target")
    ET.SubElement(t, "size", unit="KiB").text = str(extra)
    ET.SubElement(t, "node").text = "0"
    ET.SubElement(t, "block", unit="KiB").text = "131072"
    ET.SubElement(t, "requested", unit="KiB").text = "0"
    return tree


def resize(vm, uid, mib):
    if isinstance(mib, bool) or not isinstance(mib, int):
        raise ValueError("mib must be an integer multiple of 128")
    if mib < 0 or mib % 128 != 0:
        raise ValueError("mib must be a nonnegative integer multiple of 128")
    cmd = [
        "update-memory-device",
        uid,
        "--live",
        "--node",
        "0",
        "--requested-size",
        str(mib) + "MiB",
    ]
    return vm.run(*cmd)


def read_memory(tree):
    target = tree.find("./devices/memory[@model='virtio-mem']/target")
    if target is None:
        raise ValueError("virtio-mem target missing")
    out = []
    for field in ("size", "requested", "current"):
        el = target.find(field)
        if el is None or not (el.text or "").strip():
            raise ValueError(f"missing target field: {field}")
        unit = (el.get("unit") or "KiB").lower()
        n = int(el.text)
        if unit == "kib":
            if n % 1024:
                raise ValueError("partial MiB")
            n //= 1024
        elif unit != "mib":
            raise ValueError(f"unsupported unit: {unit}")
        out.append(n)
    if any(n < 0 or n % 128 or n > out[0] for n in out):
        raise ValueError("invalid memory")
    return tuple(out)


def monitor(vm, rust):
    import json
    import subprocess
    import time

    from monitor import sample, usable

    uid = vm.status()
    if not uid or not vm.active.exists():
        raise RuntimeError("Start a task guest first")
    since = time.monotonic()
    last = None
    supported = True
    while True:
        try:
            lock = vm.lock()
        except BlockingIOError:
            # Give dispatch and emergency controls priority. This was not a healthy sample.
            since = time.monotonic()
            time.sleep(5)
            continue
        with lock:
            if vm.status() != uid:
                return
            tree = ET.fromstring(vm.run("dumpxml", uid))
            limit, requested, current = (
                read_memory(tree)
                if tree.find("./devices/memory[@model='virtio-mem']") is not None
                else (0, 0, 0)
            )
            stats = sample()
            available = usable(stats)
            pressure = stats["pressure"] or available < 4096
            pending = requested != current
            now = time.monotonic()
            if pending or pressure:
                since = now
            target, weight, admit = rust(
                "policy",
                data=[
                    available + 8192 + current,
                    8192 + current,
                    8192 + limit,
                    int(now - since),
                    pressure,
                    pending,
                ],
            )
            if not pending and target != 8192 + current:
                resize(vm, uid, target - 8192)
                requested = target - 8192
                since = now
            if supported and weight != last:
                try:
                    vm.run(
                        "schedinfo",
                        uid,
                        "--live",
                        "--set",
                        f"cpu_shares={512 if weight == 50 else 1024}",
                    )
                    last = weight
                except subprocess.CalledProcessError:
                    supported = False
            print(
                json.dumps(
                    dict(
                        current_mib=current + 8192,
                        requested_mib=requested + 8192,
                        pressure=pressure,
                        cpu_weight_applied=supported,
                        admit_hint=admit and requested == current,
                    )
                ),
                flush=True,
            )
        time.sleep(5)
