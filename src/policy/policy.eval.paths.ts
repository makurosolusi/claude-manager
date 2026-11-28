import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import type { PolicyFs } from "./policy.types.ts";

// Path checks for `decide` (§3 steps 1, 3): secret names, kernel-order `..`, canonical paths, the app dir, and the
// real PolicyFs. Hook fast path: node built-ins and app.paths only.

const SECRET_BASE_RE = /^\.env(?:\..*)?$|^\.envrc$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|dsa|ecdsa|ed25519)|^credentials\.json$|^service-account\.json$/;
/** A `..` path segment: the kernel resolves a symlink before it, `path.resolve` collapses it first (§3 step 3). */
export const DOTDOT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

export function isSecretPath(p: string): boolean {
  const parts = p.toLowerCase().split(/[\\/]+/);
  return parts.some((s) => s === ".ssh" || s === ".aws") || SECRET_BASE_RE.test(parts.at(-1) ?? "");
}

/**
 * Applies each `..` to the realpath of the prefix before it, as the kernel does (`lnk/..` = parent of lnk's target).
 * Needed because `path.resolve` and Bun's realpathSync both collapse `..` lexically first. Null when a prefix is missing.
 */
function kernelDotDot(abs: string, fs: PolicyFs): string | null {
  let acc: string = sep;
  for (const seg of abs.split(/[\\/]+/)) {
    if (!seg || seg === ".") continue;
    if (seg !== "..") acc = join(acc, seg);
    else {
      const real = fs.realpath(acc);
      if (real === null) return null;
      acc = dirname(real);
    }
  }
  return acc;
}

/** Symlink-free absolute path, walking up to the nearest existing ancestor; null for a dangling link or no existing ancestor. */
export function canonical(path: string, fs: PolicyFs): string | null {
  const abs = DOTDOT_RE.test(path) ? kernelDotDot(path, fs) : path;
  if (abs === null) return null;
  const tail: string[] = [];
  for (let p = abs; ; p = dirname(p)) {
    const real = fs.realpath(p);
    if (real !== null) return join(real, ...tail);
    if (fs.lexists(p) || dirname(p) === p) return null; // a dangling link's target can't be checked
    tail.unshift(basename(p));
  }
}

const within = (root: string | null, p: string | null): boolean => {
  if (!root || !p) return false;
  const rel = relative(root, p);
  return !rel.startsWith("..") && !isAbsolute(rel);
};
/** Any target under the app dir, by its canonical path or (absolute raw paths) lexically: `..` and links can't dodge it. */
export function underAppDir(paths: string[], resolved: (string | null)[], fs: PolicyFs): boolean {
  const app = appDir();
  const real = canonical(app, fs);
  return resolved.some((p) => within(real, p) || within(app, p)) || paths.some((p) => isAbsolute(p) && within(app, resolve(p)));
}

/** ENOENT-like errors mean "not there"; anything else is rethrown with the operation and path. */
const ABSENT = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EISDIR"]);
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
  lexists: (p) => orNull("lstat", p, () => lstatSync(p)) !== null,
  readText: (p) => orNull("read", p, () => readFileSync(p, "utf8")),
  listDir: (p) => orNull("readdir", p, () => readdirSync(p)),
};
