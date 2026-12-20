#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
test "$GITHUB_REPOSITORY" = Guan21/devcrew-private
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = Linux
work="$RUNNER_TEMP"
scripts="$(cd "$(dirname "$0")" && pwd)"
mkdir "$work/kernel" "$work/ramfs"
cd "$work/kernel"
# Extract a stock Ubuntu kernel and its matching modules. Never install a guest kernel on the runner.
package=$(apt-cache depends linux-image-virtual | awk '/Depends: linux-image-[0-9].*-generic$/ {print $2;exit}')
[[ $package =~ ^linux-image-[0-9.]+-[0-9]+-generic$ ]]
version=${package#linux-image-}
apt-get download "$package" "linux-modules-$version"
if [[ ${VM_MODE:-} == vpn ]]; then
  # Stage WireGuard for the guests without configuring any runner interfaces.
  apt-get download wireguard-tools
fi
for deb in ./*.deb; do dpkg-deb -x "$deb" extracted; done
base="$PWD/extracted"
cp "$base/boot/vmlinuz-$version" "$work/vmlinuz"
test -e "$base/lib/modules/$version" || ln -s usr/lib "$base/lib"
if [[ ${VM_MODE:-} == vpn ]] && ! find "$base/lib/modules/$version" -name 'wireguard.ko*' | grep -q .; then
  apt-get download "linux-modules-extra-$version"
  dpkg-deb -x ./linux-modules-extra-"$version"_*.deb extracted
fi
depmod -b "$base" "$version"
root="$work/ramfs"
mkdir -p "$root"/{bin,dev,sys,proc,run,tmp,etc,modules}
cp "$(command -v busybox)" "$root/bin/busybox"
ln -s busybox "$root/bin/sh"
cp "$(command -v node)" "$root/bin/node"
cp "$(command -v setpriv)" "$root/bin/drop-uid"
bins=(node drop-uid)
modules=(virtio_pci virtio_net virtio_rng virtio_blk virtio_console ext4)
if [[ ${VM_MODE:-} == vpn ]]; then
  cp "$base/usr/bin/wg" "$root/bin/wg"
  # iproute2 interprets an executable named iproute as the route subcommand.
  mkdir -p "$root/bin/iproute2"
  cp "$(command -v ip)" "$root/bin/iproute2/ip"
  cp "$scripts/vpn-guest.sh" "$root/vpn-guest.sh"
  bins+=(wg iproute2/ip)
  modules+=(wireguard)
fi
for bin in "${bins[@]}"; do
  (cd "$root"; ldd "./bin/$bin" | awk '{for(i=1;i<=NF;i++) if($i ~ /^\//)print $i}' |
     while read -r lib; do cp -L --parents "$lib" .; done)
done
printf '%s\n' 'qa:x:1000:1000:QA:/tmp:/bin/sh' > "$root/etc/passwd"
printf '%s\n' 'qa:x:1000:' > "$root/etc/group"
touch "$root/modules/load"
for module in "${modules[@]}"; do
  modprobe -d "$base" -S "$version" --show-depends "$module" > "$work/modlist"
  while read -r kind file rest; do
    if [[ $kind != insmod ]]; then continue; fi
    out="$root/modules/$(basename "${file%.zst}")"
    if [[ -e $out ]]; then continue; fi
    case "$file" in
      *.zst) zstd -dc "$file" > "$out";;
      *.xz) xz -dc "$file" > "$out";;
      *.ko) cp "$file" "$out";;
      *) exit 1;;
    esac
    printf 'insmod /modules/%s\n' "$(basename "$out")" >> "$root/modules/load"
  done < "$work/modlist"
done
cp "$work/probe.cjs" "$root/probe.cjs"
if [[ ${VM_MODE:-} == collaboration ]]; then
  cp "$work/queue.cjs" "$root/queue.cjs"
fi
cat > "$root/init" <<'INIT'
#!/bin/sh
export PATH=/bin
/bin/busybox --install -s /bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
. /modules/load
for i in $(seq 1 100); do test -e /dev/vport0p1 && break; sleep 0.1; done
exec 3<>/dev/vport0p1
exec <&3 >&3 2>/dev/null
die() { echo "FAIL:$1"; poweroff -f; exit 1; }
case " $(cat /proc/cmdline) " in
  *" vmnode=1 "*) n=1;;
  *" vmnode=2 "*) n=2;;
  *) die argument;;
esac
if grep -qw desktop=1 /proc/cmdline; then
  mkdir -p /newroot
  mount /dev/vda /newroot || die rootdisk
  for m in dev proc sys; do mount --move "/$m" "/newroot/$m" || die move; done
  exec switch_root /newroot /init
fi
hostname "team-$n"
ip link set lo up || die loopback
ip link set eth0 up || die interface
ip addr add "192.168.93.$n/24" dev eth0 || die address
# BusyBox's "ip route show default" can also list connected routes.
awk 'NR>1 {
  if ($1!="eth0" || toupper($2)!="005DA8C0" || $3!="00000000" || toupper($8)!="00FFFFFF") bad=1
  found=1
} END {exit (bad || !found)}' /proc/net/route || die route
chmod 1777 /tmp
export HOME=/tmp ORCA_BACKGROUND_LAUNCH=1
if test -f /queue.cjs; then export DEVCREW_QUEUE_VM=1; fi
echo "BOOT:$(cat /proc/sys/kernel/random/boot_id)"
mkfifo /run/input
if test -f /vpn-guest.sh; then
  . /vpn-guest.sh
  vpn_start || die vpn
  vpn_forward <&3 >/run/input &
else
  cat <&3 >/run/input &
fi
forwarder=$!
set -o pipefail
/bin/drop-uid --reuid=1000 --regid=1000 --clear-groups --no-new-privs /bin/node /probe.cjs </run/input 3>&- | cat >&3 || die node
kill "$forwarder" 2>/dev/null || true
echo HALTED
poweroff -f
INIT
chmod +x "$root/init"
cd "$root"
find . -print0 | cpio --null -o -H newc --owner=0:0 > "$work/ramfs.cpio"
