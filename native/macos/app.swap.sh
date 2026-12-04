#!/bin/sh
# Swaps a staged claude-manager.app into place after the running app quits, then opens it; on failure puts the old app
# back and opens that. Started detached by native/macos/AppUpdater.swift; tested by test/app.swap.test.ts. docs/native.md.
# Usage: app.swap.sh <pid> <target.app> <staged.app> <backup.app>
# CM_SWAP_OPEN (tests only) replaces /usr/bin/open; CM_SWAP_WAIT is how many seconds to wait for <pid> (default 60).
set -u
pid=$1 target=$2 staged=$3 backup=$4
opener=${CM_SWAP_OPEN:-/usr/bin/open}
wait=${CM_SWAP_WAIT:-60}

log() { echo "app.swap: $*"; }

i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt $((wait * 10)) ]; then log "the app (pid $pid) did not quit within ${wait}s; nothing was changed"; exit 1; fi
  sleep 0.1
done

parent=$(dirname "$target")
if [ ! -w "$parent" ]; then
  log "cannot write to $parent; drag the new claude-manager.app there by hand. Nothing was changed"
  "$opener" "$target"
  exit 1
fi

rm -rf "$backup"
if ! mv "$target" "$backup"; then
  log "could not move $target aside; nothing was changed"
  "$opener" "$target"
  exit 1
fi
if ! mv "$staged" "$target"; then
  log "could not move $staged to $target; putting the old app back"
  rm -rf "$target"
  mv "$backup" "$target" || { log "could not restore $backup to $target; move it back by hand"; exit 2; }
  "$opener" "$target"
  exit 1
fi
if xattr -p com.apple.quarantine "$target" >/dev/null 2>&1; then xattr -dr com.apple.quarantine "$target"; fi
log "installed $target (previous app kept at $backup)"
"$opener" "$target"
