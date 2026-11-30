import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import type { PolicyFs } from "./policy.types.ts";

// Path checks for `decide` (§3 steps 1, 3): secret names, kernel-order `..`, canonical paths, the app dir, and the
// real PolicyFs. Hook fast path: node built-ins and app.paths only.

const SECRET_BASE_RE = /^\.env(?!\.example$).*$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|dsa|ecdsa|ed25519)|^credentials.*\.json$|^service-account.*\.json$/;
const SECRET_DIRS = [".ssh", ".aws", ".gcp"];
/** A `..` path segment: the kernel resolves a symlink before it, `path.resolve` collapses it first (§3 step 3). */
export const DOTDOT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

export function isSecretPath(p: string): boolean {
  const parts = p.toLowerCase().split(/[\\/]+/);
  return parts.some((s) => SECRET_DIRS.includes(s)) || SECRET_BASE_RE.test(parts.at(-1) ?? "");
}

/** Names a glob aimed at secrets reaches; PLAIN_PROBES tell it from a broad one (`*`, `**`, `*.json`) that reaches everything. */
const SECRET_PROBES = [".env", ".env.local", ".envrc", "x.pem", "x.key", "x.p12", "x.pfx", "id_rsa", "id_ed25519", "credentials.json", "service-account.json", ".ssh", ".aws", ".gcp"];
const PLAIN_PROBES = ["x.ts", "x.json", "readme.md", "src"];
/** More brace alternatives than this: treat the glob as aimed at secrets rather than expand it. */
const BRACE_MAX = 64;
/** Past these a glob is not read (its regex could backtrack without end): it counts as aimed at secrets. */
const MAX_GLOB_CHARS = 4096;
const MAX_GLOB_WILDCARDS = 16;

/** `a{b,c}d` → [abd, acd], innermost first; null when it grows past BRACE_MAX. An unclosed `{` stays literal. */
function expandBraces(glob: string): string[] | null {
  const out: string[] = [];
  const queue = [glob];
  for (let g = queue.pop(); g !== undefined; g = queue.pop()) {
    const m = /\{([^{}]*)\}/.exec(g);
    if (!m) out.push(g);
    else for (const alt of m[1]!.split(",")) queue.push(g.slice(0, m.index) + alt + g.slice(m.index + m[0].length));
    if (out.length + queue.length > BRACE_MAX) return null;
  }
  return out;
}

/** One glob path segment (`*`, `?`, `[..]`, `[!..]`) → regex; `*` matches dotfiles too, as in ripgrep globs. */
const segmentRe = (seg: string) =>
  new RegExp(`^${seg.replace(/[.+^$()|\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^")}$`);

/**
 * True when a file-name glob (Grep `glob`, Glob `pattern`) is aimed at secrets: a segment that names one literally
 * (`.env`, `.ssh`) or a wildcard segment that reaches a secret name but not a plain one (`.env*`, `*.pem`, `.e[n]v`).
 * A glob that can't be read (bad class, too many braces) counts.
 */
export function isSecretGlob(glob: string): boolean {
  if (glob.length > MAX_GLOB_CHARS) return true;
  const alts = expandBraces(glob.toLowerCase());
  if (!alts) return true;
  for (const seg of alts.flatMap((a) => a.split(/[\\/]+/))) {
    if (!/[*?[]/.test(seg)) {
      if (isSecretPath(seg)) return true;
      continue;
    }
    if ((seg.match(/[*?]/g)?.length ?? 0) > MAX_GLOB_WILDCARDS) return true;
    let re: RegExp;
    try {
      re = segmentRe(seg);
    } catch (err) {
      if (err instanceof SyntaxError) return true;
      throw err;
    }
    if (SECRET_PROBES.some((p) => re.test(p)) && !PLAIN_PROBES.some((p) => re.test(p))) return true;
  }
  return false;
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

/** The kernel's own limit on one path. */
const PATH_MAX = process.platform === "darwin" ? 1024 : 4096;

/** Symlink-free absolute path, walking up to the nearest existing ancestor; null for a dangling link or no existing ancestor. */
export function canonical(path: string, fs: PolicyFs): string | null {
  const abs = DOTDOT_RE.test(path) ? kernelDotDot(path, fs) : path;
  if (abs === null || Buffer.byteLength(abs) >= PATH_MAX) return null; // its links can't be followed here, only from its cwd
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

/** Claude Code / direnv config by name: `.claude/settings*.json`, `.mcp.json`, `.envrc` (the `control` cap). */
export function isControlPath(p: string): boolean {
  const parts = p.toLowerCase().split(/[\\/]+/);
  const base = parts.at(-1) ?? "";
  return base === ".mcp.json" || base === ".envrc" || (parts.at(-2) === ".claude" && /^settings[\w.-]*\.json$/.test(base));
}

/** ENOENT-like errors mean "not there"; anything else is rethrown with the operation and path. */
const ABSENT = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EISDIR"]);
function orNull<T>(op: string, path: string, fn: () => T, tooLong = false): T | null {
  try {
    return fn();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (ABSENT.has(code) || (tooLong && code === "ENAMETOOLONG")) return null;
    throw new Error(`policy ${op} ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Real `PolicyFs` for the hook (sync: one small call per check). A name too long to exist is "not there" for the path
 * checks; `info` and `listDir`, which must prove a directory empty, still throw.
 */
export const nodePolicyFs: PolicyFs = {
  realpath: (p) => orNull("realpath", p, () => realpathSync.native(p), true),
  lexists: (p) => orNull("lstat", p, () => lstatSync(p), true) !== null,
  readText: (p) => orNull("read", p, () => readFileSync(p, "utf8")),
  listDir: (p) => orNull("readdir", p, () => readdirSync(p)),
  info: (p) => orNull("lstat", p, () => {
    const s = lstatSync(p);
    return { kind: s.isFile() ? "file" as const : s.isDirectory() ? "dir" as const : s.isSymbolicLink() ? "link" as const : "other" as const, size: s.size };
  }),
};

/** `v` when it is an absolute path string, else undefined. */
export const absDir = (v: unknown): string | undefined => (typeof v === "string" && isAbsolute(v) ? v : undefined);

