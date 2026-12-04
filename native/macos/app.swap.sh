#!/bin/sh
# Swaps a staged claude-manager.app into place after the running app quits, opens it and waits for it to run; on any
# failure puts the old app back and opens that. Started detached by native/macos/AppUpdater.swift; tested by
# test/app.swap.test.ts. docs/native.md.
# Usage: app.swap.sh <pid> <target.app> <staged.app> <backup.app>
# Tests only: CM_SWAP_OPEN replaces /usr/bin/open; CM_SWAP_WAIT (default 60) and CM_SWAP_LAUNCH_WAIT (default 20) are the
# seconds to wait for <pid> to quit and for the new app to run.
set -u
pid=$1 target=$2 staged=$3 backup=$4
opener=${CM_SWAP_OPEN:-/usr/bin/open}
quit_wait=${CM_SWAP_WAIT:-60}
launch_wait=${CM_SWAP_LAUNCH_WAIT:-20}

log() { echo "app.swap: $*"; }
open_old() { "$opener" "$target" || log "could not open $target"; }
# Checks only (never used to stop anything): a process runs a program inside the new bundle.
# The list is taken before grep starts, so grep's own command line (which holds the path) is never in it.
running() { procs=$(ps -axo command=); printf '%s\n' "$procs" | grep -F -q -- "$target/Contents/MacOS/"; }

i=0
while ps -p "$pid" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt $((quit_wait * 10)) ]; then log "the app (pid $pid) did not quit within ${quit_wait}s; nothing was changed"; exit 1; fi
  sleep 0.1
done

parent=$(dirname "$target")
if [ ! -w "$parent" ]; then
  log "cannot write to $parent; drag the new claude-manager.app there by hand. Nothing was changed"
  open_old
  exit 1
fi
if ! codesign --verify --deep --strict "$staged"; then
  log "the staged app's signature is not valid; nothing was changed"
  open_old
  exit 1
fi

rm -rf "$backup"
if ! mv "$target" "$backup"; then
  log "could not move $target aside; nothing was changed"
  open_old
  exit 1
fi
if ! mv "$staged" "$target"; then
  log "could not move $staged to $target; putting the old app back"
  rm -rf "$target"
  mv "$backup" "$target" || { log "could not restore $backup to $target; move it back by hand"; exit 2; }
  open_old
  exit 1
fi
if xattr -p com.apple.quarantine "$target" >/dev/null 2>&1; then xattr -dr com.apple.quarantine "$target"; fi

if "$opener" "$target"; then
  i=0
  while [ "$i" -lt $((launch_wait * 10)) ]; do
    if running; then log "installed $target (previous app kept at $backup)"; exit 0; fi
    i=$((i + 1))
    sleep 0.1
  done
  log "the new app did not start within ${launch_wait}s; putting the old app back"
else
  log "could not open the new app; putting the old app back"
fi
if mv "$target" "$staged" && mv "$backup" "$target"; then
  open_old
else
  log "could not restore $backup to $target; move it back by hand"
  exit 2
fi
exit 1
