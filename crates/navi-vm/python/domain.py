import xml.etree.ElementTree as ET


def domain(name, uuid, disk, iso, cid, install=False):
    root = ET.Element("domain", type="kvm")

    ET.SubElement(root, "name").text = name
    ET.SubElement(root, "uuid").text = uuid
    ET.SubElement(root, "memory", unit="GiB").text = "8"
    ET.SubElement(root, "currentMemory", unit="GiB").text = "8"
    ET.SubElement(root, "vcpu").text = "4"

    os_el = ET.SubElement(root, "os")
    ET.SubElement(os_el, "type", arch="x86_64", machine="q35").text = "hvm"

    features = ET.SubElement(root, "features")
    ET.SubElement(features, "acpi")
    ET.SubElement(features, "apic")

    ET.SubElement(root, "cpu", mode="host-passthrough")

    # Let the host exchange the installer for the setup CD at first reboot.
    if install:
        ET.SubElement(root, "on_reboot").text = "destroy"

    devices = ET.SubElement(root, "devices")
    ET.SubElement(devices, "controller", type="sata", index="0")

    cdrom = ET.SubElement(devices, "disk", type="file", device="cdrom")
    ET.SubElement(cdrom, "driver", name="qemu", type="raw")
    ET.SubElement(cdrom, "source", file=str(iso))
    ET.SubElement(cdrom, "target", dev="sda", bus="sata")
    ET.SubElement(cdrom, "readonly")
    ET.SubElement(cdrom, "boot", order="1" if install else "2")

    hd = ET.SubElement(devices, "disk", type="file", device="disk")
    ET.SubElement(hd, "driver", name="qemu", type="qcow2")
    ET.SubElement(hd, "source", file=str(disk))
    ET.SubElement(hd, "target", dev="sdb", bus="sata")
    ET.SubElement(hd, "boot", order="2" if install else "1")

    vsock = ET.SubElement(devices, "vsock", model="virtio")
    ET.SubElement(vsock, "cid", auto="no", address=str(cid))

    ET.SubElement(devices, "console", type="pty")

    return ET.tostring(root, encoding="utf-8", xml_declaration=True).decode("utf-8")
