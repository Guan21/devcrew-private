#!/bin/bash
set -e

dir=/opt/DevCrew
link="/usr/bin/orca-ide"
shim="$dir/resources/bin/orca-ide"
sandbox="$dir/chrome-sandbox"

# Only touch package files in root-owned directories without group or public write access.
trusted_path() {
  local metadata owner mode links
  [ ! -L "$1" ] || return 1
  metadata="$(stat -c '%u %a %h' -- "$1")" || return 1
  read -r owner mode links <<EOF
$metadata
EOF
  [ "$owner" = 0 ] && [ "$((0$mode & 022))" = 0 ] || return 1
  [ -d "$1" ] || { [ -f "$1" ] && [ "$links" = 1 ]; }
}

is_owned_link() {
  [ -L "$link" ] || return 1
  local raw resolved
  raw="$(readlink -- "$link")" || return 1
  case "$raw" in
    "$shim"|/opt/Orca/resources/bin/orca-ide|/opt/orca-ide/resources/bin/orca-ide|/opt/orca/resources/bin/orca-ide) ;;
    *) return 1 ;;
  esac
  # Legacy package directories may already be gone during an upgrade.
  resolved="$(readlink -f -- "$link" 2>/dev/null || true)"
  [ -z "$resolved" ] || [ "$raw" = "$resolved" ]
}

for parent in /opt "$dir" "$dir/resources" "$dir/resources/bin"; do
  [ -d "$parent" ] && trusted_path "$parent" || exit 0
done

if [ -f "$sandbox" ] && trusted_path "$sandbox"; then
  chmod 4755 "$sandbox"
fi

if [ -f "$shim" ] && [ -x "$shim" ] && trusted_path "$shim"; then
  if { [ ! -e "$link" ] && [ ! -L "$link" ]; } || is_owned_link; then
    ln -sfn -- "$shim" "$link"
  fi
fi

exit 0
