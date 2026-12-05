import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { MIRROR_FILE } from "./brain.mirror.ts";
import { brainRoot } from "./brain.paths.ts";
import { BRAIN_SECTIONS, type BrainListRow, type BrainSectionId } from "./brain.types.ts";

// Readable names for brain keys. A key is a path with every non-alphanumeric character turned into `-` (projectKeyOf),
// so `/a/b-c` and `/a/b/c` share one key: decoding asks the filesystem which folders really exist.

/** The key shape of a path (same rule as `projectKeyOf`). */
export const encodePath = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");

/** Claude Code puts worker worktrees in `<project>/.claude/worktrees/<name>`; its key holds this marker. */
const WORKTREE_MARK = "--claude-worktrees-";

/** Folder read errors that only mean "this branch can't match": gone, not a folder, locked, a symlink loop, too long, out of fds, bad disk. */
const NO_MATCH = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG", "EMFILE", "EIO"]);

/** Names in `dir`, or none when it is not a readable folder (that branch of the walk simply can't match). */
function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if (NO_MATCH.has((err as NodeJS.ErrnoException)?.code ?? "")) return [];
    throw new Error(`decode brain key: read ${dir}: ${(err as Error).message}`, { cause: err });
  }
}

/** Deepest folder under `dir` that spells out a prefix of `rest`, and what is left of `rest` after it. */
function walk(dir: string, rest: string): { dir: string; rest: string } {
  if (!rest) return { dir, rest };
  let best = { dir, rest };
  // Longest names first: `bun-pm` must win over `bun` when both exist.
  const hits = entries(dir).filter((n) => rest === encodePath(n) || rest.startsWith(`${encodePath(n)}-`)).sort((a, b) => b.length - a.length);
  for (const name of hits) {
    const r = walk(join(dir, name), rest.slice(encodePath(name).length + 1));
    if (!r.rest) return r;
    if (r.rest.length < best.rest.length) best = r;
  }
  return best;
}

/**
 * The real path behind `key`. When no folder matches all of it, the deepest existing folder is kept and the rest is
 * one last segment (its dashes can't be told apart from slashes), with `exists: false`.
 */
export function decodeKey(key: string, root = "/", platform: string = process.platform): { path: string; exists: boolean } {
  // Windows: `C:\work` is keyed `C--work`, so the drive is the root and the rest decodes as on Unix.
  const drive = platform === "win32" && root === "/" ? /^([a-zA-Z])-(-.*)?$/.exec(key) : null;
  if (drive) {
    root = `${drive[1]}:\\`;
    key = drive[2] ?? "";
    if (!key) return { path: root, exists: existsSync(root) };
  }
  if (!key.startsWith("-")) return { path: key, exists: false };
  const { dir, rest } = walk(root, key.slice(1));
  return rest ? { path: join(dir, rest.replace(/^-+/, "")), exists: false } : { path: dir, exists: true };
}

/** `{ parent, name }` for a worker worktree key, else null. */
export function worktreeOf(key: string): { parent: string; name: string } | null {
  const at = key.indexOf(WORKTREE_MARK);
  return at > 0 ? { parent: key.slice(0, at), name: key.slice(at + WORKTREE_MARK.length) } : null;
}

/** The last two segments of a path: "makuro-solusi/claude-smart-model". */
export const shortName = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || path;

/** How long a decoded name is reused; the brains dir changing (a brain added or removed) drops the cache sooner. */
export const DECODE_TTL_MS = 30_000;
let cache: { at: number; rootMtime: number; names: Map<string, { path: string; exists: boolean }> } | null = null;

const rootMtime = () => {
  try {
    return statSync(brainRoot()).mtimeMs;
  } catch (err) {
    // No brains dir yet: nothing is listed. Unreadable: NaN never equals itself, so the cache is never reused.
    return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? 0 : Number.NaN;
  }
};

/**
 * `decodeKey` behind a short cache (a list walks the disk once per brain), keyed by the brains dir mtime. Any read error
 * reads as a missing folder, so one odd folder never fails the whole list.
 */
export function decodeKeyCached(key: string, now = Date.now()): { path: string; exists: boolean } {
  const mtime = rootMtime();
  if (!cache || now - cache.at > DECODE_TTL_MS || cache.rootMtime !== mtime) cache = { at: now, rootMtime: mtime, names: new Map() };
  let hit = cache.names.get(key);
  if (!hit) {
    try {
      hit = decodeKey(key);
    } catch (err) {
      // The code only: the message holds the folder path, which a log must not carry.
      const code = ((err as Error).cause as NodeJS.ErrnoException | undefined)?.code ?? "unknown";
      console.warn(`brain name: decoding a brain key failed (${code}), shown as missing`);
      hit = { path: `/${key.split("-").filter(Boolean).join("/")}`, exists: false }; // a guess, but never the raw key as a name
    }
    cache.names.set(key, hit);
  }
  return hit;
}

/** A list row with a name, real path, and the folder and mirror facts; never a raw key as the name. */
export function describeRow(row: BrainListRow): BrainListRow {
  const decoded = row.cwd ? { path: row.cwd, exists: existsSync(row.cwd) } : decodeKeyCached(row.key);
  const mirrored = existsSync(join(claudeDir(), "projects", row.key, "memory", MIRROR_FILE));
  return { ...row, name: shortName(decoded.path), path: decoded.path, ...(decoded.exists ? {} : { missing: true as const }), ...(mirrored ? { mirrored: true as const } : {}) };
}

const zero = () => Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, 0])) as Record<BrainSectionId, number>;

/**
 * Folds worker worktree rows under their parent project (`worktrees`, newest first). A parent with no brain of its own
 * gets a row with zero notes so its worktrees still have a home. Keeps the input order (newest change first).
 */
export function foldWorktrees(rows: readonly BrainListRow[]): BrainListRow[] {
  const out = rows.filter((r) => !worktreeOf(r.key)).map((r) => ({ ...r }));
  for (const r of rows) {
    const wt = worktreeOf(r.key);
    if (!wt) continue;
    let parent = out.find((p) => p.key === wt.parent);
    if (!parent) {
      const d = decodeKeyCached(wt.parent);
      parent = { key: wt.parent, updatedAt: r.updatedAt, counts: zero(), name: shortName(d.path), path: d.path, ...(d.exists ? {} : { missing: true as const }) };
      out.push(parent);
    }
    parent.worktrees = [...(parent.worktrees ?? []), { ...r, name: wt.name }];
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}
