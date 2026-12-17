import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// test-only: fake `security` and `secret-tool` programs. They keep their items in $FAKE_STORE and log every argv to $FAKE_LOG
// (the `security -i` stdin line too, its hex value replaced). Like the owner's ssh session, the default keychain is System:
// a command that does not name the login keychain (last word) writes nowhere (-61, exit 195) and finds nothing (44).
// FAKE_LOCKED=1: the login keychain is locked with no screen session (exit 36). FAKE_ADD_EXIT=<n>: the add fails with n.
// FAKE_SLOW=1: show-keychain-info hangs for 5 s (a password prompt nobody answers).
const SECURITY = `#!/bin/sh
echo "security $*" >> "$FAKE_LOG"
if [ "$1" = "-i" ]; then
  read line
  echo "stdin $line" | sed 's/-X [0-9a-f]*/-X <hex>/' >> "$FAKE_LOG"
  set -- $line
  while [ $# -gt 0 ]; do
    case "$1" in -a) acct="$2"; shift;; -X) hex="$2"; shift;; esac
    last="$1"
    shift
  done
  case "$last" in *Library/Keychains/login.keychain-db*) ;; *) echo "SecKeychainItemCreateFromContent (<default>): Write permissions error." >&2; exit 195;; esac
  [ "$FAKE_LOCKED" = 1 ] && { echo "add-generic-password: User interaction is not allowed." >&2; exit 36; }
  [ -n "$FAKE_ADD_EXIT" ] && { echo "SecKeychainItemCreateFromContent: raw-tool-output" >&2; exit "$FAKE_ADD_EXIT"; }
  printf %s "$hex" | xxd -r -p > "$FAKE_STORE/$acct"
  exit 0
fi
sub="$1"; shift
while [ $# -gt 0 ]; do
  case "$1" in -a) acct="$2"; shift;; esac
  last="$1"
  shift
done
case "$last" in *Library/Keychains/login.keychain-db) login=1;; *) login=0;; esac
if [ "$FAKE_LOCKED" = 1 ] && [ "$login" = 1 ]; then echo "security: $sub: User interaction is not allowed." >&2; exit 36; fi
case "$sub" in
  show-keychain-info) [ "$FAKE_SLOW" = 1 ] && exec sleep 5; [ "$login" = 1 ] || exit 50; echo "Keychain $last no-timeout" >&2;;
  find-generic-password) [ "$login" = 1 ] && [ -f "$FAKE_STORE/$acct" ] || exit 44; cat "$FAKE_STORE/$acct"; echo;;
  delete-generic-password) [ "$login" = 1 ] || exit 44; rm -f "$FAKE_STORE/$acct";;
esac
`;
const SECRET_TOOL = `#!/bin/sh
echo "secret-tool $*" >> "$FAKE_LOG"
sub="$1"; shift
for last; do :; done
case "$sub" in
  store) cat > "$FAKE_STORE/$last";;
  lookup) [ -n "$FAKE_KEYRING_SLOW" ] && exec sleep 8; [ -n "$FAKE_KEYRING_ERR" ] && { echo "keyring is locked" >&2; exit 2; }; [ -f "$FAKE_STORE/$last" ] || exit 1; cat "$FAKE_STORE/$last";;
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
  const saved = { PATH: process.env.PATH, FAKE_LOG: process.env.FAKE_LOG, FAKE_STORE: process.env.FAKE_STORE, FAKE_LOCKED: process.env.FAKE_LOCKED, FAKE_ADD_EXIT: process.env.FAKE_ADD_EXIT, FAKE_SLOW: process.env.FAKE_SLOW };
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.FAKE_LOG = log;
  process.env.FAKE_STORE = store;
  const restore = () => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  return { log, store, restore };
}
