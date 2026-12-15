#!/bin/bash
set -e

# RPM passes an instance count; dpkg passes the package lifecycle action.
case "${1-}" in
  0 | remove | purge) ;;
  *) exit 0 ;;
esac

link="/usr/bin/orca-ide"
if [ -L "$link" ]; then
  target="$(readlink -- "$link" || true)"
  case "$target" in
    /opt/DevCrew/resources/bin/orca-ide|/opt/Orca/resources/bin/orca-ide|/opt/orca-ide/resources/bin/orca-ide|/opt/orca/resources/bin/orca-ide)
      rm -f "$link"
      ;;
  esac
fi

exit 0
