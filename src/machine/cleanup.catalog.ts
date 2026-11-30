import { constants, type Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { CleanupId } from "../server/machine.types.ts";
import { UUID_RE, type Protected } from "./cleanup.protect.ts";
import { DEFAULT_WALK_CAPS, walkSize } from "./disk.walk.ts";
import { rootDir, type TrashRoot } from "./trash.store.ts";

// The cleanup catalogue (PLAN/18 §7): which entries each id may offer, and the rule that selects them. The browser only
// ever sends an id; every path is fixed here. Never offered: backups/ (ours and Claude Code's), memory/, and the rest of §7's
// "shown only" list.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Anything written this recently is kept whatever the item (a session may still be writing it). */
export const RECENT_MS = DAY_MS;
const CORRUPT_KEEP_DAYS = 30;
const CM_TMP_DEPTH = 3;
const CM_SKIP_TOP = new Set(["trash", "backups"]);
const SESSION_DIR = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const COPY_RE = /\.(orphaned|superseded)-/;
const LEGACY_DIRS = ["todos", "statsig", "logs", "image-cache"];

/** One entry as measured now; `rel` is relative to `rootDir(root)`. `partial` = why its walk is incomplete (never selected). */
export interface Candidate { root: TrashRoot; rel: string; abs: string; isDir: boolean; sig: string; newestMs: number; bytes: number; ids: string[]; markerMs: number | null; partial: string | null }
/** What a selector sees: the clock, N in days, and the protected set. */
export interface SelectCtx { nowMs: number; days: number; prot: Protected }
interface Item { root: TrashRoot; retention: boolean; list: () => Promise<string[]>; age: (c: Candidate, ctx: SelectCtx) => boolean }

const real = (st: { isDirectory(): boolean; isSymbolicLink(): boolean }) => st.isDirectory() && !st.isSymbolicLink();

/** Names inside `rootDir(root)/rel`; a missing dir, a file or a symlinked dir has none (a link is never walked into). */
async function children(root: TrashRoot, rel: string): Promise<string[]> {
  const abs = join(rootDir(root), rel);
  const st = await lstat(abs).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw new Error(`cleanup: read ${root}/${rel}: ${err.message}`, { cause: err });
  });
  if (!st || !real(st)) return [];
  return (await readdir(abs)).sort();
}

const isRealDir = (root: TrashRoot, rel: string) => lstat(join(rootDir(root), rel)).then(real, () => false);
const under = (rel: string) => async () => (await children("claude", rel)).map((n) => `${rel}/${n}`);
const olderThanN = (c: Candidate, ctx: SelectCtx) => c.newestMs < ctx.nowMs - ctx.days * DAY_MS;
const beforeOldestClaude = (c: Candidate, ctx: SelectCtx) => c.newestMs < (ctx.prot.oldestClaudeStartMs ?? ctx.nowMs) - HOUR_MS;

async function transcripts(): Promise<string[]> {
  const out: string[] = [];
  for (const p of await children("claude", "projects")) {
    if (!(await isRealDir("claude", `projects/${p}`))) continue;
    for (const n of await children("claude", `projects/${p}`)) {
      if (n === "memory") continue;
      const dir = await isRealDir("claude", `projects/${p}/${n}`);
      if (n.endsWith(".jsonl") || COPY_RE.test(n) || (dir && SESSION_DIR.test(n))) out.push(`projects/${p}/${n}`);
    }
  }
  return out;
}

async function pluginOrphans(): Promise<string[]> {
  const out: string[] = [];
  for (const m of await children("plugins", "cache")) {
    for (const p of await children("plugins", `cache/${m}`)) {
      for (const v of await children("plugins", `cache/${m}/${p}`)) {
        const rel = `cache/${m}/${p}/${v}`;
        if (await lstat(join(rootDir("plugins"), rel, ".orphaned_at")).then((s) => s.isFile(), () => false)) out.push(rel);
      }
    }
  }
  return out;
}

/** `cm/**\/*.tmp` up to depth 3 and `cm/host/state.json.corrupt-*`; the trash and backups are never walked. */
async function cmLeftovers(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, depth: number) => {
    for (const n of await children("cm", rel)) {
      const r = rel ? `${rel}/${n}` : n;
      if (!rel && CM_SKIP_TOP.has(n)) continue;
      if (n.endsWith(".tmp") || (rel === "host" && n.startsWith("state.json.corrupt-"))) out.push(r);
      else if (depth < CM_TMP_DEPTH) await walk(r, depth + 1);
    }
  };
  await walk("", 1);
  return out;
}

const ITEMS: Record<CleanupId, Item> = {
  transcripts: { root: "claude", retention: true, list: transcripts, age: olderThanN },
  "file-history": { root: "claude", retention: true, list: under("file-history"), age: olderThanN },
  "shell-snapshots": { root: "claude", retention: false, list: under("shell-snapshots"), age: beforeOldestClaude },
  "debug-logs": { root: "claude", retention: false, list: under("debug"), age: (c, ctx) => c.newestMs < ctx.nowMs - DAY_MS },
  "legacy-dirs": { root: "claude", retention: false, list: async () => (await Promise.all(LEGACY_DIRS.map((d) => under(d)()))).flat(), age: () => true },
  plans: { root: "claude", retention: true, list: under("plans"), age: olderThanN },
  "paste-cache": { root: "claude", retention: true, list: under("paste-cache"), age: olderThanN },
  "session-env": { root: "claude", retention: true, list: under("session-env"), age: olderThanN },
  "plugin-orphans": {
    root: "plugins", retention: false, list: pluginOrphans,
    // null = `ps` succeeded and no claude runs; a failed `ps` sets prot.all, which `verdict` protects.
    age: (c, ctx) => c.markerMs !== null && c.markerMs < (ctx.prot.oldestClaudeStartMs ?? Infinity),
  },
  "vault-forgotten": {
    root: "cm", retention: false, age: olderThanN,
    list: async () => (await children("cm", "host/vault")).filter((n) => SESSION_DIR.test(n.split(".")[0]!)).map((n) => `host/vault/${n}`),
  },
  "cm-leftovers": {
    root: "cm", retention: false, list: cmLeftovers,
    age: (c, ctx) => c.newestMs < ctx.nowMs - (c.rel.endsWith(".tmp") ? DAY_MS : CORRUPT_KEEP_DAYS * DAY_MS),
  },
};

/** Every catalogue id, in display order. */
export const CLEANUP_IDS = Object.keys(ITEMS) as CleanupId[];
export const isCleanupId = (v: unknown): v is CleanupId => typeof v === "string" && Object.hasOwn(ITEMS, v);
/** True when the item's default N is R and it is blocked while R can't be told. */
export const usesRetention = (id: CleanupId) => ITEMS[id].retention;
export const itemRoot = (id: CleanupId) => ITEMS[id].root;
/** Candidate rels for `id` (relative to its root), before any selection. */
export const listEntries = (id: CleanupId) => ITEMS[id].list();

const statOrNull = (root: TrashRoot, rel: string, abs: string) => lstat(abs).catch((err: NodeJS.ErrnoException) => {
  if (err.code === "ENOENT") return null;
  throw new Error(`cleanup: stat ${root}/${rel}: ${err.message}`, { cause: err });
});

/** What an entry is, to tell a replacement from it: an inode number alone is given out again (at once on Linux). `mode` holds the type. */
const sigOf = (st: Stats) => [st.dev, st.ino, st.mtimeMs, st.size, st.mode & constants.S_IFMT].join(":");

/** The entry's `Candidate.sig` as it is now; null when it is gone. */
export async function signature(root: TrashRoot, rel: string): Promise<string | null> {
  const st = await statOrNull(root, rel, join(rootDir(root), rel));
  return st && sigOf(st);
}

/** Measures one entry without following links; null when it is gone. `deadlineMs` (performance.now() time) ends a dir walk. */
export async function inspect(root: TrashRoot, rel: string, deadlineMs = Infinity): Promise<Candidate | null> {
  const abs = join(rootDir(root), rel);
  const st = await statOrNull(root, rel, abs);
  if (!st) return null;
  const isDir = real(st);
  const w = isDir ? await walkSize(abs, { ...DEFAULT_WALK_CAPS, maxMs: Math.max(0, Math.min(DEFAULT_WALK_CAPS.maxMs, deadlineMs - performance.now())) }) : null;
  // A walk cut short by Claude Code's own sweep deleting the entry is "gone", not "partial".
  if (w?.partial && !(await statOrNull(root, rel, abs))) return null;
  const marker = root === "plugins" && isDir ? await lstat(join(abs, ".orphaned_at")).then((s) => s.mtimeMs, () => null) : null;
  return {
    root, rel, abs, isDir, sig: sigOf(st), newestMs: Math.max(st.mtimeMs, w?.newestMtimeMs ?? 0), bytes: w ? w.bytes : st.blocks > 0 ? st.blocks * 512 : st.size,
    ids: (rel.match(UUID_RE) ?? []).map((id) => id.toLowerCase()), markerMs: marker, partial: w?.partial ? (w.reason ?? "partial") : null,
  };
}

/**
 * "yes" = select it; "protected" = it would be selected but a session or recent write keeps it, or its walk is partial (its
 * newest write and size are unknown); "no" = not this item's.
 */
export function verdict(id: CleanupId, c: Candidate, ctx: SelectCtx): "yes" | "protected" | "no" {
  if (c.rel.split("/").includes("memory")) return "no";
  if (c.partial) return "protected";
  if (!ITEMS[id].age(c, ctx)) return "no";
  if (ctx.prot.all || c.newestMs > ctx.nowMs - RECENT_MS || c.ids.some((i) => ctx.prot.ids.has(i))) return "protected";
  return "yes";
}
