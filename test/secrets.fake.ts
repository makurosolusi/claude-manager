import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// test-only: fake `security` and `secret-tool` programs. They keep their items in $FAKE_STORE and log every argv to $FAKE_LOG.
const SECURITY = `#!/bin/sh
echo "security $*" >> "$FAKE_LOG"
if [ "$1" = "-i" ]; then
  read line
  set -- $line
  while [ $# -gt 0 ]; do
    case "$1" in -a) acct="$2"; shift;; -X) hex="$2"; shift;; esac
    shift
  done
  printf %s "$hex" | xxd -r -p > "$FAKE_STORE/$acct"
  exit 0
fi
sub="$1"; shift
while [ $# -gt 0 ]; do
  case "$1" in -a) acct="$2"; shift;; esac
  shift
done
case "$sub" in
  find-generic-password) [ -f "$FAKE_STORE/$acct" ] || exit 44; cat "$FAKE_STORE/$acct"; echo;;
  delete-generic-password) rm -f "$FAKE_STORE/$acct";;
esac
`;
const SECRET_TOOL = `#!/bin/sh
echo "secret-tool $*" >> "$FAKE_LOG"
sub="$1"; shift
for last; do :; done
case "$sub" in
  store) cat > "$FAKE_STORE/$last";;
  lookup) [ -f "$FAKE_STORE/$last" ] || exit 1; cat "$FAKE_STORE/$last";;
  clear) rm -f "$FAKE_STORE/$last";;
esac
`;

/** Puts the fakes first on PATH; `log` is every argv they were run with, `store` holds their items. */
export function installFakes(dir: string): { log: string; store: string; restore: () => void } {
  const bin = join(dir, "bin");
  const store = join(dir, "store");
  mkdirSync(bin, { recursive: true });
  mkdirSync(store, { recursive: true });
  for (const [name, body] of [["security", SECURITY], ["secret-tool", SECRET_TOOL]] as const) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const log = join(dir, "argv.log");
  const saved = { PATH: process.env.PATH, FAKE_LOG: process.env.FAKE_LOG, FAKE_STORE: process.env.FAKE_STORE };
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.FAKE_LOG = log;
  process.env.FAKE_STORE = store;
  const restore = () => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  return { log, store, restore };
}
