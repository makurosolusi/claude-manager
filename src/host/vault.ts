import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { findTranscript, isSafeSessionId } from "../managers/transcript.read.ts";
import { hostDir } from "./host.paths.ts";

const HEAD_BYTES = 4096;
const NEWLINE = 0x0a;

export interface VaultMeta {
  /** Bytes of the source already copied (always ends on a newline). */
  offset: number;
  size: number;
  mtimeMs: number;
  sourcePath: string;
  cwd?: string;
}

/** Private transcript copies live here, dir 0700, files 0600 (transcripts hold whatever tools read). */
export const vaultDir = () => join(hostDir(), "vault");

const fail = (op: string, id: string, path: string, err: unknown): never => {
  throw new Error(`vault ${op} ${id} (${path}): ${(err as Error).message}`, { cause: err });
};
const checkId = (id: string) => {
  if (!isSafeSessionId(id)) throw new Error(`vault: invalid session id ${JSON.stringify(id)}`);
};
const copyPath = (id: string) => join(vaultDir(), `${id}.jsonl`);
const oldPath = (id: string) => join(vaultDir(), `${id}.1.jsonl`);
const metaPath = (id: string) => join(vaultDir(), `${id}.meta.json`);
const subDir = (id: string) => join(vaultDir(), id, "subagents");

const ensureDir = (dir: string) => (mkdirSync(dir, { recursive: true, mode: 0o700 }), chmodSync(dir, 0o700));

function readMeta(id: string): VaultMeta | null {
  try {
    return JSON.parse(readFileSync(metaPath(id), "utf8")) as VaultMeta;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return fail("read meta", id, metaPath(id), err);
  }
}

function writeMeta(id: string, meta: VaultMeta): void {
  const tmp = `${metaPath(id)}.tmp`;
  writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600 });
  renameSync(tmp, metaPath(id));
}

function readRange(path: string, start: number, length: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** True when the source no longer starts with the bytes already copied (or shrank). */
function rewritten(meta: VaultMeta, source: string, id: string): boolean {
  try {
    if (statSync(source).size < meta.offset) return true;
    const n = Math.min(HEAD_BYTES, meta.offset);
    return n > 0 && !readRange(source, 0, n).equals(readRange(copyPath(id), 0, n));
  } catch (err) {
    return fail("compare head", id, source, err);
  }
}

/** Starts a new copy generation when the source was rewritten; the previous one is kept as `<id>.1.jsonl`. */
export function rotateIfRewritten(sessionId: string, sourcePath?: string): boolean {
  checkId(sessionId);
  const meta = readMeta(sessionId);
  const source = sourcePath ?? meta?.sourcePath;
  if (!meta || !source || !existsSync(source) || !existsSync(copyPath(sessionId))) return false;
  if (!rewritten(meta, source, sessionId)) return false;
  try {
    renameSync(copyPath(sessionId), oldPath(sessionId)); // replaces any older generation
  } catch (err) {
    return fail("rotate", sessionId, copyPath(sessionId), err);
  }
  writeMeta(sessionId, { ...meta, offset: 0, size: 0 });
  return true;
}

// ponytail: subagent files are re-copied whole when their size differs; they are small, make them incremental if that changes.
function copySubagents(id: string, source: string): void {
  const from = join(dirname(source), id, "subagents");
  let names: string[];
  try {
    names = readdirSync(from).filter((n) => n.endsWith(".jsonl"));
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return;
    return fail("list subagents", id, from, err);
  }
  const to = subDir(id);
  ensureDir(to);
  for (const name of names) {
    const src = join(from, name);
    const dst = join(to, name);
    try {
      if (existsSync(dst) && statSync(dst).size === statSync(src).size) continue;
      copyFileSync(src, dst);
      chmodSync(dst, 0o600);
    } catch (err) {
      fail("copy subagent", id, src, err);
    }
  }
}

/** Appends the source's new complete lines to the vault copy; returns bytes appended, or null when no source exists. */
export function copyIncremental(sessionId: string, sourcePath?: string): number | null {
  checkId(sessionId);
  const source = sourcePath ?? findTranscript(sessionId);
  if (!source || !existsSync(source)) return null;
  ensureDir(vaultDir());
  rotateIfRewritten(sessionId, source);
  const meta: VaultMeta = readMeta(sessionId) ?? { offset: 0, size: 0, mtimeMs: 0, sourcePath: source };
  let added = 0;
  try {
    const st = statSync(source);
    const chunk = readRange(source, meta.offset, Math.max(0, st.size - meta.offset));
    const end = chunk.lastIndexOf(NEWLINE) + 1; // a half-written last line waits for the next copy
    if (end > 0) {
      const fd = openSync(copyPath(sessionId), "a", 0o600);
      try {
        writeSync(fd, chunk, 0, end);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      chmodSync(copyPath(sessionId), 0o600);
      added = end;
    }
    writeMeta(sessionId, { ...meta, sourcePath: source, offset: meta.offset + added, size: st.size, mtimeMs: st.mtimeMs });
  } catch (err) {
    return fail("copy", sessionId, source, err);
  }
  copySubagents(sessionId, source);
  return added;
}

/** True when the vault holds a copy of this session (false for an id that can't have one). */
export const hasVaultCopy = (sessionId: string): boolean => isSafeSessionId(sessionId) && existsSync(copyPath(sessionId));

/** Where a shorter source is kept before a restore replaces it; a timestamped name when one is already kept. */
const truncatedPath = (id: string) => {
  const p = join(vaultDir(), `${id}.truncated.jsonl`);
  return existsSync(p) ? join(vaultDir(), `${id}.truncated.${Date.now()}.jsonl`) : p;
};

/**
 * Puts the vault copy back at the original path when Claude Code's transcript is gone, or shorter than the copy
 * (`restored-truncated`: the shorter source is kept in the vault as `<id>.truncated.jsonl`, never dropped). `noop`
 * when the source is at least as long as the copy; `missing` when there is nothing to restore.
 */
export function restore(sessionId: string): "noop" | "restored" | "restored-truncated" | "missing" {
  checkId(sessionId);
  const meta = readMeta(sessionId);
  const found = findTranscript(sessionId) ?? (meta && existsSync(meta.sourcePath) ? meta.sourcePath : null);
  if (!meta || !existsSync(copyPath(sessionId))) return found ? "noop" : "missing";
  const target = found ?? meta.sourcePath;
  try {
    if (found) {
      if (statSync(found).size >= statSync(copyPath(sessionId)).size) return "noop";
      const keep = truncatedPath(sessionId);
      copyFileSync(found, keep);
      chmodSync(keep, 0o600);
    }
    ensureDir(dirname(target));
    const tmp = `${target}.restore.tmp`;
    copyFileSync(copyPath(sessionId), tmp);
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
    const subs = subDir(sessionId);
    if (existsSync(subs)) {
      const out = join(dirname(target), sessionId, "subagents");
      ensureDir(out);
      for (const name of readdirSync(subs)) copyFileSync(join(subs, name), join(out, name));
    }
  } catch (err) {
    return fail("restore", sessionId, target, err);
  }
  return found ? "restored-truncated" : "restored";
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

/** Total bytes in the vault and the number of sessions with a copy. */
export function vaultSize(): { bytes: number; sessions: number } {
  const dir = vaultDir();
  if (!existsSync(dir)) return { bytes: 0, sessions: 0 };
  try {
    const files = walk(dir);
    return {
      bytes: files.reduce((sum, f) => sum + statSync(f).size, 0),
      sessions: readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.jsonl$/i.test(n)).length,
    };
  } catch (err) {
    throw new Error(`vault size ${dir}: ${(err as Error).message}`, { cause: err });
  }
}

/** Removes every vault file of one session. */
export function forgetVault(sessionId: string): void {
  checkId(sessionId);
  const truncated = existsSync(vaultDir()) ? readdirSync(vaultDir()).filter((n) => n.startsWith(`${sessionId}.truncated.`)).map((n) => join(vaultDir(), n)) : [];
  for (const p of [copyPath(sessionId), oldPath(sessionId), metaPath(sessionId), join(vaultDir(), sessionId), ...truncated]) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch (err) {
      fail("forget", sessionId, p, err);
    }
  }
}
