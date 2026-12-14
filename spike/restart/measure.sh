#!/bin/bash
# SPIKE: jangan merge ke main. Item 6: wall time of B (process start -> first fresh echo), 5 handoffs on one child.
set -euo pipefail
SP="$1"; HERE="$(cd "$(dirname "$0")" && pwd)"
rm -rf "$SP"; mkdir -p "$SP"
bun "$HERE/parent-a.ts" "$SP" exit >/dev/null
for i in 1 2 3 4 5; do
  t0=$(python3 -c 'import time;print(time.time())')
  line=$(bun "$HERE/parent-b.ts" "$SP" reattach | grep -E 'first fresh|FAIL' || true)
  t1=$(python3 -c 'import time;print(time.time())')
  echo "run $i: wall $(python3 -c "print(round(($t1-$t0)*1000))") ms (incl. bun start+exit) | $line"
done
P=$(python3 -c "import json;print(json.load(open('$SP/meta.json'))['pid'])")
kill -TERM "$P"; echo "stopped child $P"
