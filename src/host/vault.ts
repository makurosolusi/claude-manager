import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { findTranscript, isSafeSessionId } from "../managers/transcript.read.ts";
import { hostDir } from "./host.paths.ts";
import { hostLog } from "./host.state.ts";
import { ensureDir, fsyncDir, fsyncFile, readRange, settleCopy, syncJsonlDir } from "./vault.files.ts";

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

const isMeta = (m: unknown): m is VaultMeta => {
  const v = m as Partial<VaultMeta> | null;
  return !!v && typeof v === "object" && Number.isSafeInteger(v.offset) && v.offset! >= 0 && typeof v.size === "number" &&
    typeof v.mtimeMs === "number" && typeof v.sourcePath === "string" && v.sourcePath !== "";
};

/** The meta, or null when none. A broken one is set aside (it would fail every tick) and a fresh generation starts. */
function readMeta(id: string): VaultMeta | null {
  let text: string;
  try {
    text = readFileSync(metaPath(id), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return fail("read meta", id, metaPath(id), err);
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (err) {
    v = err;
  }
  if (isMeta(v)) return v;
  return freshGeneration(id, v instanceof Error ? v.message : "unexpected shape");
}

/**
 * Moves a broken meta to `<id>.meta.json.corrupt-<ts>` and the copy it described to `<id>.1.jsonl` (its offset is
 * unknown, so appending to it could duplicate or skip lines); the next copy starts from byte 0.
 */
function freshGeneration(id: string, why: string): null {
  try {
    renameSync(metaPath(id), `${metaPath(id)}.corrupt-${Date.now()}`);
    if (existsSync(copyPath(id))) renameSync(copyPath(id), oldPath(id));
  } catch (err) {
    return fail("set aside broken meta", id, metaPath(id), err);
  }
  hostLog(`vault: meta of ${id} was unreadable (${why}); set aside, starting a fresh copy`);
  return null;
}

/** Atomic: a unique tmp file (0600), fsynced, then renamed over the meta. */
function writeMeta(id: string, meta: VaultMeta): void {
  const tmp = `${metaPath(id)}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(meta), { mode: 0o600 });
    fsyncFile(tmp);
    renameSync(tmp, metaPath(id));
  } catch (err) {
    rmSync(tmp, { force: true });
    fail("write meta", id, metaPath(id), err);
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

// ponytail: subagent files are re-copied whole when the source is larger; they are small, make them incremental if that changes.
function copySubagents(id: string, source: string): void {
  try {
    syncJsonlDir(join(dirname(source), id, "subagents"), subDir(id));
  } catch (err) {
    fail("copy subagents", id, source, err);
  }
}

/** Appends the source's new complete lines to the vault copy; returns bytes appended, or null when no source exists. */
export function copyIncremental(sessionId: string, sourcePath?: string): number | null {
  checkId(sessionId);
  const source = sourcePath ?? findTranscript(sessionId);
  if (!source || !existsSync(source)) return null;
  ensureDir(vaultDir());
  rotateIfRewritten(sessionId, source);
  const prior: VaultMeta = readMeta(sessionId) ?? { offset: 0, size: 0, mtimeMs: 0, sourcePath: source };
  let added = 0;
  try {
    // Drops bytes a crash left after the last recorded offset, or the next append would write them twice.
    const meta = { ...prior, offset: settleCopy(copyPath(sessionId), prior.offset) };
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
    fsyncFile(tmp); // the bytes must be on disk before the rename makes them the transcript
    renameSync(tmp, target);
    fsyncDir(dirname(target));
    syncJsonlDir(subDir(sessionId), join(dirname(target), sessionId, "subagents")); // never replaces a larger live file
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

/** Removes every vault file of one session: `<id>.*` (copies, meta, truncated and corrupt files) and its `<id>/` dir. */
export function forgetVault(sessionId: string): void {
  checkId(sessionId);
  const names = existsSync(vaultDir()) ? readdirSync(vaultDir()).filter((n) => n === sessionId || n.startsWith(`${sessionId}.`)) : [];
  for (const p of names.map((n) => join(vaultDir(), n))) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch (err) {
      fail("forget", sessionId, p, err);
    }
  }
}
