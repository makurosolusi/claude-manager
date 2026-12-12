// What a note rests on: file refs (git blob hash) and commit refs, and which of them changed. Fail-open: an unreadable ref is never stale.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { MAX_REFS, REF_PATH_RE } from "./brain.ops.ts";
import { brainDir, ensureBrainDir } from "./brain.paths.ts";
import type { BrainRef } from "./brain.types.ts";

/** Files hashed per check, files over this size are not hashed, and the length of a stored hash. */
export const MAX_FILES_CHECKED = 30;
const MAX_FILE_BYTES = 2_000_000;
export const REF_HASH_LEN = 12;
/** `--ref` values: files, or one `role:<x>` / `model:<x>` that names who wrote the note. */
export const MAX_REF_ARGS = 3;
const COMMIT_PREFIX = "commit:";
const PATH_IN_TEXT = /(?:^|[\s("'`])((?:[\w.-]+\/)*[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,5})(?=$|[\s)"'`,;:])/g;

/** Git's blob id of `bytes` (sha1 of "blob <size>\0" + content), cut to REF_HASH_LEN. */
export function blobHash(bytes: Uint8Array): string {
  const h = new Bun.CryptoHasher("sha1");
  h.update(`blob ${bytes.length}\0`);
  h.update(bytes);
  return h.digest("hex").slice(0, REF_HASH_LEN);
}

/** Splits `--ref` values into the writer tag and the refs; more than MAX_REF_ARGS is an error. */
export function splitRefArgs(values: readonly string[] = []): { by?: string; refs: string[] } {
  if (values.length > MAX_REF_ARGS) throw new CliError(`at most ${MAX_REF_ARGS} --ref values (got ${values.length})`);
  const tag = values.find((v) => /^(?:role|model):/.test(v));
  return { ...(tag ? { by: tag } : {}), refs: values.filter((v) => v !== tag) };
}

/** `p` relative to `cwd` when it names a path inside it, else null. */
function inside(cwd: string, p: string): string | null {
  const rel = relative(cwd, isAbsolute(p) ? p : resolve(cwd, p));
  return rel && !rel.startsWith("..") && !isAbsolute(rel) && REF_PATH_RE.test(rel) ? rel : null;
}

function hashOf(abs: string): string | null {
  try {
    const st = statSync(abs);
    return st.isFile() && st.size <= MAX_FILE_BYTES ? blobHash(readFileSync(abs)) : null;
  } catch {
    return null; // missing or unreadable: no ref for it
  }
}

/** Refs for a new note: existing files named in `text` (at most 3) and the `--ref` values (files or `commit:<sha>`), hashed now; at most MAX_REFS. */
export function buildRefs(cwd: string, text: string, extra: readonly string[] = []): BrainRef[] {
  const out = new Map<string, BrainRef>();
  const add = (p: string, strict: boolean) => {
    if (out.size >= MAX_REFS || out.has(p)) return;
    if (p.startsWith(COMMIT_PREFIX)) {
      if (!/^commit:[0-9a-f]{7,40}$/.test(p)) throw new CliError(`--ref ${p}: expected commit:<7-40 hex>`);
      out.set(p, { p, h: "" });
      return;
    }
    const rel = inside(cwd, p);
    const h = rel ? hashOf(join(cwd, rel)) : null;
    if (rel && h) out.set(rel, { p: rel, h });
    else if (strict) throw new CliError(`--ref ${p}: not a file inside ${cwd} (or commit:<sha>)`);
  };
  for (const v of extra) add(v, true);
  const fromText = [...text.matchAll(PATH_IN_TEXT)].map((m) => m[1]!).filter((p) => p.includes("/") || /\.(?:ts|tsx|js|json|md|sql|css|yml|yaml|toml)$/.test(p));
  for (const p of fromText.slice(0, MAX_REF_ARGS)) add(p, false);
  return [...out.values()];
}

type Cache = Record<string, { m: number; h: string }>;
const cacheFile = (key: string) => join(brainDir(key), "refs.cache.json");

function readCache(key: string): Cache {
  try {
    return JSON.parse(readFileSync(cacheFile(key), "utf8")) as Cache;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !(err instanceof SyntaxError)) process.stderr.write(`claude-manager brain: ref cache skipped (${(err as Error).message})\n`);
    return {}; // none yet, or a torn file: rehash
  }
}

/** Does `sha` still exist as a commit in the repo at `cwd`? True when git can't tell. */
function commitExists(cwd: string, sha: string): boolean {
  const r = Bun.spawnSync(["git", "cat-file", "-e", `${sha}^{commit}`], { cwd, stdout: "ignore", stderr: "ignore", timeout: 1500 });
  return r.exitCode === 0 || r.exitCode === null;
}

export interface StaleOptions {
  /** Also check commit refs (daily housekeeping; a session start does not spawn git for them). */
  commits?: boolean;
}

/**
 * Ids of notes with a ref that changed: its file's blob hash differs from the stored one, or the file is gone. At most
 * MAX_FILES_CHECKED distinct files per call, hashed only when their mtime changed since the last check (`refs.cache.json`).
 */
export function staleIds(cwd: string, key: string, notes: readonly { id: string; refs?: BrainRef[] }[], o: StaleOptions = {}): Set<string> {
  const stale = new Set<string>();
  const withRefs = notes.filter((n) => n.refs?.length);
  if (!withRefs.length) return stale;
  const cache = readCache(key);
  const now = new Map<string, string | null>();
  let dirty = false;
  const current = (p: string): string | null => {
    if (now.has(p)) return now.get(p)!;
    let h: string | null = null;
    if (now.size < MAX_FILES_CHECKED) {
      try {
        const st = statSync(join(cwd, p));
        const c = cache[p];
        if (c && c.m === st.mtimeMs) h = c.h;
        else if (st.isFile() && st.size <= MAX_FILE_BYTES) {
          h = blobHash(readFileSync(join(cwd, p)));
          cache[p] = { m: st.mtimeMs, h };
          dirty = true;
        }
      } catch (err) {
        h = (err as NodeJS.ErrnoException).code === "ENOENT" ? "" : null; // "" = gone, null = unknown
      }
    } else h = null;
    now.set(p, h);
    return h;
  };
  for (const n of withRefs) {
    for (const r of n.refs!) {
      const gone = r.p.startsWith(COMMIT_PREFIX) ? !!o.commits && !commitExists(cwd, r.p.slice(COMMIT_PREFIX.length)) : (() => {
        const h = current(r.p);
        return h !== null && !h.startsWith(r.h);
      })();
      if (gone) stale.add(n.id);
    }
  }
  // Entries for files no note refers to any more only grow the cache.
  const referenced = new Set(withRefs.flatMap((n) => n.refs!.map((r) => r.p)));
  for (const p of Object.keys(cache)) if (!referenced.has(p)) { delete cache[p]; dirty = true; }
  if (dirty) {
    try {
      ensureBrainDir(key);
      writeFileSync(cacheFile(key), JSON.stringify(cache));
    } catch (err) {
      process.stderr.write(`claude-manager brain: ref cache not saved (${(err as Error).message})\n`);
    }
  }
  return stale;
}
