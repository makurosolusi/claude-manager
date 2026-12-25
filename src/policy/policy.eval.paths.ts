import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { isVaultPath } from "./policy.vault.ts";
import type { PolicyFs } from "./policy.types.ts";

// Secret file names and the real PolicyFs. Hook fast path: node built-ins only.

/** Templates and public halves: never secrets. */
const HARMLESS_RE = /\.(?:example|sample|template|dist|pub)$/;
const SECRET_RE =
  /^\.env(?:rc)?(?:[.*~_-].*)?$|^[\w-]+\.env$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-].*)?$|^[\w.-]*credentials[\w.-]*\.json$|^service-account[\w.-]*\.json$|^\.netrc$|^\.pgpass$/;
const SECRET_DIRS = [".ssh", ".aws", ".gcp"];
const SHORT_NAME_RE = /^[^.~]{1,6}~\d+(?:\.[^.]{1,3})?$/;
const DIR_HARMLESS_RE = /^(?:config|known_hosts(?:\.old)?)$/;

/** True for a path that holds a secret: `.env` files, private keys, credential files. Name only, the file is not read. */
export function isSecretPath(p: string): boolean {
  // Windows opens `.env.`, `.env ` and the stream `.env::$DATA` as `.env`.
  const parts = p.toLowerCase().split(/[\\/]+/).map((s) => s.replace(/:.*$/, "").replace(/[. ]+$/, ""));
  const base = parts.at(-1)!;
  if (isVaultPath(p)) return true;
  if (HARMLESS_RE.test(base)) return false;
  // An 8.3 short name (`ENV~1`, `SSH~1`) can be any file: ask.
  return SECRET_RE.test(base) || (parts.some((s) => SECRET_DIRS.includes(s)) && !DIR_HARMLESS_RE.test(base)) || parts.some((s) => SHORT_NAME_RE.test(s));
}

/**
 * ENOENT-like errors mean "not there"; anything else is rethrown with the operation and path. EBADF is one too: macOS cannot
 * resolve `/dev/stdin` when fd 0 is a pipe (the hook's own case, its input arrives on a pipe), so there is no real path to give.
 */
const ABSENT = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EISDIR", "ENAMETOOLONG", "EBADF"]);
function orNull<T>(op: string, path: string, fn: () => T): T | null {
  try {
    return fn();
  } catch (err) {
    if (ABSENT.has((err as NodeJS.ErrnoException).code ?? "")) return null;
    throw new Error(`policy ${op} ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Real `PolicyFs` for the hook (sync: one small call per check). */
export const nodePolicyFs: PolicyFs = {
  realpath: (p) => orNull("realpath", p, () => realpathSync.native(p)),
  readText: (p) => orNull("read", p, () => readFileSync(p, "utf8")),
  listDir: (p) => orNull("list", p, () => readdirSync(p)),
};

/** `v` when it is an absolute path string, else undefined. */
export const absDir = (v: unknown): string | undefined => (typeof v === "string" && isAbsolute(v) ? v : undefined);
