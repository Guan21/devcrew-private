#!/bin/bash
set -euo pipefail
root="$RUNNER_TEMP/beta-transition"
driver=v/acceptance-runner/beta-upgrade.mjs
app='DevCrew Beta.app'
mkdir "$root"
printf '%s\n' '{"kind":"candidate-upgrade","status":"FAIL","errorCategory":"preparation"}' > "$root/upgrade.json"
exec 3>&1 > "$root/setup.log" 2>&1
test ! -e "$RUNNER_TEMP/devcrew-installed-candidate"
test ! -e "$HOME/Library/Application Support/DevCrew Beta"
test "$(git -C p rev-parse HEAD)" = "$ORCA_BUILD_COMMIT"
test "$(git -C p rev-parse 'HEAD^{tree}')" = "$PRODUCT_TREE"
test "$(git -C v rev-parse HEAD)" = "$GITHUB_SHA"
node --test v/acceptance-runner/{beta-upgrade,mac-candidate}.test.mjs
node "$driver" candidate-plan > "$root/versions"
previous=$(sed -n '1p' "$root/versions")
replacement=$(sed -n '2p' "$root/versions")
case "$CANDIDATE_FROM/$previous" in
  beta2/1.4.197-beta.2|beta4/1.4.197-beta.4|beta5/1.4.197-beta.5) ;;
  *) exit 1 ;;
esac
test "$replacement" = 1.4.197-beta.6
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 150 --retry 2 \
  -o "$root/$previous.dmg" "https://github.com/Guan21/devcrew-private/releases/download/v$previous/DevCrew-Beta-$previous-$TARGET.dmg"
node "$driver" candidate-verify
mkdir "$root/installed" "$root/mount"
mounted=0
trap 'if [[ "$mounted" == 1 ]]; then hdiutil detach "$root/mount"; fi' EXIT
for phase in previous replacement; do
  version="$previous"
  if [[ "$phase" == replacement ]]; then
    version="$replacement"
    mv "$root/installed/$app" "$root/previous.app"
  fi
  hdiutil attach -readonly -nobrowse -mountpoint "$root/mount" "$root/$version.dmg" >/dev/null
  mounted=1
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$root/mount/$app/Contents/Info.plist")" = dev.devcrew.beta
  ditto "$root/mount/$app" "$root/installed/$app"
  hdiutil detach "$root/mount"
  mounted=0
  codesign --verify --deep --strict "$root/installed/$app"
  if [[ "$phase" == replacement ]]; then
    python3 v/acceptance-runner/mac-upgrade-observe.py >&3 2>/dev/null &
    observer=$!
  fi
  rc=0
  node "$driver" "candidate-$phase" > "$root/$phase.log" 2>&1 || rc=$?
  if [[ "$phase" == replacement ]]; then
    touch "$root/probe-complete"
    wait "$observer" || echo "Mac observations unavailable" >&3
  fi
  if [[ "$rc" != 0 ]]; then exit "$rc"; fi
done
node "$driver" candidate-reopen > "$root/reopen.log" 2>&1
