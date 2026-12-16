#!/bin/bash
# Build only in a disposable GitHub-hosted runner. No loop devices or host filesystem bind mounts.
set -euo pipefail
stage=guard
trap 'printf "ERROR:build-%s:%d\n" "$stage" "$LINENO" >&2' ERR
[[ $EUID == 0 && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
[[ ${GITHUB_REPOSITORY:-} == Guan21/devcrew-private && ${RUNNER_OS:-} == Linux && ${ImageOS:-} == ubuntu24 ]]
[[ ${RUNNER_TEMP:-} == /home/runner/work/_temp && $(realpath -e "$RUNNER_TEMP") == "$RUNNER_TEMP" ]]
[[ $(dpkg --print-architecture) == amd64 ]]
grep -qx 'VERSION_CODENAME=noble' /etc/os-release
[[ ${PRODUCT_SHA:-} =~ ^[a-f0-9]{40}$ && ${PRODUCT_TREE:-} =~ ^[a-f0-9]{40}$ ]]

if [[ ${1:-} != private ]]; then
  exec env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LC_ALL=C \
    GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted GITHUB_REPOSITORY=Guan21/devcrew-private \
    RUNNER_OS=Linux ImageOS=ubuntu24 RUNNER_TEMP="$RUNNER_TEMP" PRODUCT_SHA="$PRODUCT_SHA" PRODUCT_TREE="$PRODUCT_TREE" \
    unshare --mount --pid --fork --propagation private --mount-proc /bin/bash "$0" private
fi

stage=inputs
deb="$RUNNER_TEMP/desktop.deb"
probe="$RUNNER_TEMP/probe"
image="$RUNNER_TEMP/guest.raw"
[[ -f $deb && ! -L $deb && ! -e $image && ! -L $image ]]
[[ $(dpkg-deb -f "$deb" Package) == orca-ide && $(dpkg-deb -f "$deb" Architecture) == amd64 ]]
for entry in node confirm.py desktop-guest.mjs team-panel-observation.mjs native-confirmation.mjs node_modules/{playwright,playwright-core,@playwright/test}/package.json; do
  [[ -f $probe/$entry ]]
done
root=$(mktemp -d "$RUNNER_TEMP/root.XXXXXXXX")
stage=bootstrap
debootstrap --variant=minbase --arch=amd64 --include=ca-certificates,ubuntu-keyring,util-linux \
  --keyring=/usr/share/keyrings/ubuntu-archive-keyring.gpg noble "$root" https://archive.ubuntu.com/ubuntu/

stage=dependencies
chmod 755 "$root"
# The host resolver is used only for signed archive downloads, then discarded.
rm -f "$root/etc/resolv.conf"
cp -L /etc/resolv.conf "$root/etc/resolv.conf"
cat > "$root/etc/apt/sources.list" <<'APT'
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu/ noble main universe
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu/ noble-updates main universe
deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu/ noble-security main universe
APT
printf '#!/bin/sh\nexit 101\n' > "$root/usr/sbin/policy-rc.d"
chmod 755 "$root/usr/sbin/policy-rc.d"
packages=(
  busybox-static coreutils util-linux locales iproute2 dbus dbus-bin dbus-daemon dbus-x11
  dbus-system-bus-common dbus-session-bus-common
  xvfb openbox x11-utils xauth fonts-dejavu-core fonts-liberation
  gnome-keyring libsecret-1-0 libsecret-tools dconf-gsettings-backend gsettings-desktop-schemas
  at-spi2-core gir1.2-atspi-2.0 python3-gi python3-pyatspi libglib2.0-bin
  libasound2t64 libgbm1 libgtk-3-0t64 libnss3 libxss1 libgl1 libgl1-mesa-dri libegl1
  libnotify4 libxtst6 xdg-utils libatspi2.0-0t64 libuuid1 xdotool xclip
)
guest=(chroot "$root" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LC_ALL=C DEBIAN_FRONTEND=noninteractive)
"${guest[@]}" apt-get update -o APT::Update::Error-Mode=any
stage=packages
# Install only signed distribution packages before introducing the app to this root.
"${guest[@]}" apt-get install --no-install-recommends -y "${packages[@]}"
"${guest[@]}" apt-get check
"${guest[@]}" id messagebus
for required in usr/share/dbus-1/system.conf usr/share/dbus-1/session.conf usr/bin/dbus-uuidgen usr/bin/dbus-run-session usr/bin/dbus-daemon; do
  [[ -s "$root/$required" ]]
done
"${guest[@]}" apt-get clean
: > "$root/etc/resolv.conf"
printf '127.0.0.1 localhost\n::1 localhost\n' > "$root/etc/hosts"
printf 'devcrew-qa\n' > "$root/etc/hostname"

stage=install
# No host /dev, /sys, network or runner environment in the package installation.
offline=(unshare --net --pid --fork --mount --propagation private --mount-proc="$root/proc"
  "${guest[@]}" /usr/bin/setpriv --bounding-set=-sys_admin,-sys_module,-sys_ptrace,-net_admin,-sys_rawio,-sys_boot,-sys_time,-sys_chroot)
stage=unpack
install -m644 "$deb" "$root/tmp/desktop.deb"
"${offline[@]}" dpkg --unpack /tmp/desktop.deb
stage=configure
"${offline[@]}" dpkg --configure orca-ide
[[ -z $("${offline[@]}" dpkg --audit) ]]
stage=locale
"${offline[@]}" locale-gen en_US.UTF-8
stage=account
"${offline[@]}" useradd --create-home --uid 1000 --user-group --shell /bin/bash qa
[[ $("${offline[@]}" id -g qa) == 1000 ]]
[[ $("${offline[@]}" dpkg-query -W -f='${Status}' orca-ide) == 'install ok installed' ]]

stage=identity
exe=/opt/DevCrew/orca-ide
[[ $("${offline[@]}" dpkg-query -L orca-ide | grep -Fx "$exe") == "$exe" ]]
[[ -x $root$exe && ! -L $root$exe ]]
[[ $(readlink -- "$root/usr/bin/orca-ide") == /opt/DevCrew/resources/bin/orca-ide ]]
[[ -x "$root/opt/DevCrew/resources/bin/orca-ide" && ! -L "$root/opt/DevCrew/resources/bin/orca-ide" ]]
[[ $(cat "$root/opt/DevCrew/resources/package-type") == deb ]]
for asset in "$root$exe" "$root/opt/DevCrew/resources/source-identity.json"; do
  [[ -f $asset && ! -L $asset && $(stat -c %u "$asset") == 0 ]]
  [[ -z $(find "$asset" -perm /022 -print -quit) ]]
done
[[ $(sha256sum "$root/tmp/desktop.deb" | cut -d' ' -f1) == $(sha256sum "$deb" | cut -d' ' -f1) ]]
install -d "$root/opt/probe/node_modules/@playwright"
install -m755 "$probe/node" "$root/opt/probe/node"
install -m644 "$probe/confirm.py" "$probe/desktop-guest.mjs" "$probe/team-panel-observation.mjs" "$probe/native-confirmation.mjs" "$root/opt/probe/"
for package in playwright playwright-core @playwright/test; do
  module=$(realpath -e "$probe/node_modules/$package")
  [[ -z $(find "$module" ! -type d ! -type f -print -quit) ]]
  cp -a --no-preserve=ownership "$module" "$root/opt/probe/node_modules/$package"
done
"${offline[@]}" /opt/probe/node - "$PRODUCT_SHA" "$PRODUCT_TREE" <<'NODE'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const crypto = require('node:crypto')
const dir = '/opt/DevCrew/resources/'
const meta = JSON.parse(fs.readFileSync(dir + 'source-identity.json', 'utf8'))
assert.equal(meta.dirty, false)
assert.equal(meta.commit, process.argv[2])
assert.equal(meta.tree, process.argv[3])
assert.equal(meta.appAsarSha256,crypto.createHash('sha256').update(fs.readFileSync(dir+'app.asar')).digest('hex'))
assert.equal(process.versions.node.split('.')[0], '24')
require.resolve('@playwright/test', {paths:['/opt/probe']})
NODE
{
  printf 'EXE=%q\nPRODUCT_SHA=%s\nPRODUCT_TREE=%s\n' "$exe" "$PRODUCT_SHA" "$PRODUCT_TREE"
  printf 'DEB_SHA256=%s\n' "$(sha256sum "$deb" | cut -d' ' -f1)"
  printf 'EXE_SHA256=%s\n' "$(sha256sum "$root$exe" | cut -d' ' -f1)"
} > "$root/etc/devcrew-package"
cp "$root/etc/devcrew-package" "$RUNNER_TEMP/desktop-install.txt"

stage=sandbox
[[ ! -L "$root/opt/DevCrew/chrome-sandbox" ]]
helper=$(stat -c '%u:%g:%a' "$root/opt/DevCrew/chrome-sandbox")
[[ $helper == '0:0:4755' ]]
printf 'HELPER_MODE=%s\n' "${helper##*:}" >> "$RUNNER_TEMP/desktop-install.txt"
rm -f "$root/tmp/desktop.deb" "$root/usr/sbin/policy-rc.d" "$root/etc/machine-id" "$root/var/lib/dbus/machine-id"
rm -rf "$root/var/lib/apt/lists" "$root/var/log/apt"
install -d "$root/dev" "$root/proc" "$root/sys" "$root/run" "$root/tmp" "$root/var/lib/dbus"
ln -s /etc/machine-id "$root/var/lib/dbus/machine-id"
install -d -m700 "$root/var/lib/devcrew-qa"

cat > "$root/usr/local/bin/desktop-session" <<'SESSION'
#!/bin/bash
set -euo pipefail
umask 077
phase=31
trap 'exit "$phase"' ERR
cd "$HOME"
touch "$XAUTHORITY"
xauth add "$DISPLAY" . "$(mcookie)"
Xvfb "$DISPLAY" -screen 0 1440x1000x24 -nolisten tcp -auth "$XAUTHORITY" </dev/null &
for attempt in {1..150}; do
  if xdpyinfo </dev/null >/dev/null 2>&1; then break; fi
  sleep 0.2
done
xdpyinfo </dev/null >/dev/null
openbox --sm-disable </dev/null &

phase=32
export GNOME_KEYRING_CONTROL="$XDG_RUNTIME_DIR/keyring"
mkdir -m700 "$GNOME_KEYRING_CONTROL"
# stdin holds a random, root-owned guest login secret, not runner credentials.
timeout 30 gnome-keyring-daemon --unlock --control-directory="$GNOME_KEYRING_CONTROL" >/dev/null
exec </dev/null
timeout 30 gnome-keyring-daemon --start --components=secrets --control-directory="$GNOME_KEYRING_CONTROL" >/dev/null
timeout 30 gdbus call --session --dest org.freedesktop.secrets \
  --object-path /org/freedesktop/secrets/collection/login \
  --method org.freedesktop.DBus.Properties.Get org.freedesktop.Secret.Collection Locked | grep -Fq 'false'

phase=33
gsettings set org.gnome.desktop.interface toolkit-accessibility true
timeout 30 gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
  --method org.a11y.Bus.GetAddress >/dev/null

phase=34
/usr/bin/python3 /opt/probe/confirm.py &
helper=$!
for attempt in {1..600}; do
  kill -0 "$helper"
  if [[ -S /tmp/devcrew-confirm.sock ]]; then break; fi
  sleep 0.2
done
[[ -S /tmp/devcrew-confirm.sock && $(stat -c '%u:%a' /tmp/devcrew-confirm.sock) == 1000:600 ]]
phase=35
exec 4>/run/qa-out
printf 'BOOT:%s\n' "$BOOT_ID" >&4
# Reserve FD 4 for framed replies. Child stdout is not a control channel.
/opt/probe/node /opt/probe/desktop-guest.mjs </run/qa-in >/dev/null
printf 'HALTED\n' >&4
SESSION

cat > "$root/init" <<'INIT'
#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
exec 3<&0
exec </dev/null >/dev/null 2>&1
powerdown(){
  trap - ERR
  sync
  /bin/busybox poweroff -f || true
  while :; do sleep 1; done
}
fail(){
  printf 'ERROR:%s\n' "$stage" >&3
  powerdown
}
stage=mounts
trap fail ERR
[[ $$ == 1 ]]
for entry in /dev /proc /sys; do mountpoint -q "$entry"; done
mount -t tmpfs -o nosuid,nodev,mode=755 tmpfs /run
mount -t tmpfs -o nosuid,nodev,mode=1777 tmpfs /tmp
mkdir -p /dev/shm /dev/pts
mountpoint -q /dev/shm || mount -t tmpfs -o nosuid,nodev,mode=1777 tmpfs /dev/shm
mountpoint -q /dev/pts || mount -t devpts -o nosuid,noexec,gid=5,mode=620 devpts /dev/pts
[[ -e /dev/fd ]] || ln -s /proc/self/fd /dev/fd
stage=node
case " $(cat /proc/cmdline) " in
  *" vmnode=1 "*) VMNODE=1 ;;
  *" vmnode=2 "*) VMNODE=2 ;;
  *) fail ;;
esac
VMIP=192.168.93.$VMNODE
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id)
hostname "devcrew-qa-$VMNODE"
printf '127.0.0.1 localhost\n127.0.1.1 devcrew-qa-%s\n::1 localhost\n' "$VMNODE" >/etc/hosts

stage=network
ip link set lo up
for attempt in {1..150}; do
  if [[ -d /sys/class/net/eth0 ]]; then break; fi
  sleep 0.1
done
[[ -d /sys/class/net/eth0 ]]
if [[ -e /proc/sys/net/ipv6/conf/eth0/disable_ipv6 ]]; then
  echo 1 > /proc/sys/net/ipv6/conf/eth0/disable_ipv6
fi
ip addr add "$VMIP/24" dev eth0
ip link set eth0 up
[[ -z $(ip route show default) && -z $(ip -6 route show default) ]]

stage=account
. /etc/devcrew-package
[[ $(id -u qa) == 1000 ]]
helper=$(stat -c '%u:%g:%a' /opt/DevCrew/chrome-sandbox)
[[ $helper == '0:0:4755' || $helper == '0:0:755' ]]
mkfifo -m 600 /run/qa-in /run/qa-out
chown qa:qa /run/qa-in /run/qa-out
cat <&3 >/run/qa-in &
cat </run/qa-out >&3 &
output_forwarder=$!
install -d -o qa -g qa -m700 /run/user/1000
state=/var/lib/devcrew-qa
umask 077
if [[ ! -e $state/login ]]; then head -c 32 /dev/urandom | base64 -w0 > "$state/login"; fi
count=0
if [[ -f $state/boot-count ]]; then read -r count < "$state/boot-count"; fi
[[ $count =~ ^[0-9]+$ ]]
echo "$((++count))" > "$state/boot-count"
umask 022

stage=machineid
mkdir -p /run/dbus
dbus-uuidgen > /etc/machine-id
stage=dbus
dbus-daemon --system --nofork --nopidfile 3>&- &
bus=$!
for attempt in {1..100}; do
  kill -0 "$bus"
  [[ ! -S /run/dbus/system_bus_socket ]] || break
  sleep 0.1
done
[[ -S /run/dbus/system_bus_socket ]]
stage=systembus
timeout 15 dbus-send --system --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.ListNames >/dev/null
stage=desktop
if [[ "$VMNODE" == 1 ]]; then
  # Only this isolated guest can add the one fixed secondary test address.
  (
    trap - ERR
    while [[ ! -f /run/user/1000/add-test-address ]]; do sleep 0.25; done
    ip addr add 192.168.93.3/24 dev eth0
    while [[ ! -f /run/user/1000/drop-test-address ]]; do sleep 0.25; done
    ip addr del 192.168.93.3/24 dev eth0
  ) 3>&- &
fi
rc=0
runuser -u qa -- env -i HOME=/home/qa USER=qa LOGNAME=qa PATH="$PATH" \
  VMNODE="$VMNODE" VMIP="$VMIP" BOOT_ID="$BOOT_ID" DEV_CREW_VM_BOOT_COUNT="$count" \
  EXE="$EXE" PRODUCT_SHA="$PRODUCT_SHA" PRODUCT_TREE="$PRODUCT_TREE" \
  LANG=en_US.UTF-8 LANGUAGE=en_US:en XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=GNOME \
  XAUTHORITY=/run/user/1000/Xauthority ACCESSIBILITY_ENABLED=1 \
  XDG_CONFIG_HOME=/home/qa/.config XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:99 ORCA_BACKGROUND_LAUNCH=1 \
  dbus-run-session -- /usr/local/bin/desktop-session < "$state/login" 3>&- || rc=$?
case "$rc" in
  0) wait "$output_forwarder"; powerdown ;;
  31) stage=display ;;
  32) stage=keyring ;;
  33) stage=accessibility ;;
  34) stage=confirm ;;
  35) wait "$output_forwarder" || true; stage=probe ;;
esac
fail
INIT
chmod 755 "$root/init" "$root/usr/local/bin/desktop-session"
stage=image
size=$(du -sm "$root" | cut -f1)
truncate -s "$((size + 2048))M" "$image"
mkfs.ext4 -q -F -m 0 -L devcrew-qa -d "$root" "$image"
chmod 0644 "$image"
e2fsck -fn "$image"
printf 'Guest root image verified\n'
