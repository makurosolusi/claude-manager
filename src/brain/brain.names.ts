import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { MIRROR_FILE } from "./brain.mirror.ts";
import { BRAIN_SECTIONS, type BrainListRow, type BrainSectionId } from "./brain.types.ts";

// Readable names for brain keys. A key is a path with every non-alphanumeric character turned into `-` (projectKeyOf),
// so `/a/b-c` and `/a/b/c` share one key: decoding asks the filesystem which folders really exist.

/** The key shape of a path (same rule as `projectKeyOf`). */
export const encodePath = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");

/** Claude Code puts worker worktrees in `<project>/.claude/worktrees/<name>`; its key holds this marker. */
const WORKTREE_MARK = "--claude-worktrees-";

/** Names in `dir`, or none when it is not a readable folder (that branch of the walk simply can't match). */
function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") return [];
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
export function decodeKey(key: string, root = "/"): { path: string; exists: boolean } {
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
export const shortName = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/") || path;

/** A list row with a name, real path, and the folder and mirror facts; never a raw key as the name. */
export function describeRow(row: BrainListRow): BrainListRow {
  const decoded = row.cwd ? { path: row.cwd, exists: existsSync(row.cwd) } : decodeKey(row.key);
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
      const d = decodeKey(wt.parent);
      parent = { key: wt.parent, updatedAt: r.updatedAt, counts: zero(), name: shortName(d.path), path: d.path, ...(d.exists ? {} : { missing: true as const }) };
      out.push(parent);
    }
    parent.worktrees = [...(parent.worktrees ?? []), { ...r, name: wt.name }];
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}
