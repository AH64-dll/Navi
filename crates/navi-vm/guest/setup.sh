#!/usr/bin/env bash
set -euo pipefail
umask 022

die() { echo "setup: $*" >&2; exit 1; }
(( EUID == 0 )) || die "run as root"
virt=$(systemd-detect-virt --vm) || die "refusing host/non-VM"
[[ $virt == kvm ]] || die "refusing non-KVM guest ($virt)"
[[ -b /dev/disk/by-label/NAVISETUP ]] || die "NAVISETUP disk not found"

src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
for f in navi-seed navi-seed.service navi-worker.service; do
  [[ -f "$src/$f" && ! -L "$src/$f" ]] || die "missing regular file: $src/$f"
done

if ! id -u naviworker >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /home/naviworker \
    --shell /usr/sbin/nologin --user-group naviworker
fi
[[ "$(id -u naviworker)" != 0 && "$(id -Gn naviworker)" == naviworker ]] || die "naviworker must have a private, unprivileged group"
install -d -o naviworker -g naviworker -m 0700 /home/naviworker
install -o root -g root -m 0755 "$src/navi-seed" /usr/local/sbin/navi-seed
install -o root -g root -m 0644 "$src/navi-seed.service" "$src/navi-worker.service" /etc/systemd/system/

python3 -m venv /opt/navi-venv
/opt/navi-venv/bin/python -m pip install --disable-pip-version-check --no-cache-dir 'playwright==1.56.0'
systemctl daemon-reload
systemctl enable navi-worker.service
