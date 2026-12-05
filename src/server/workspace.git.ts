import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gitRoot } from "../claude/claude.paths.ts";
import { hidden } from "../machine/process.group.ts";

// Git chip of a sidebar row: branch, a dirty flag and whether the folder is a linked worktree (then `repo` is the main
// checkout, so the page can fold it under that project). Branch and repo come from files; only `dirty` spawns git, once
// per folder per CHIP_TTL_MS, and the page asks on load and on focus, never per row on a timer.

export const CHIP_TTL_MS = 30_000;
/** A `git status` that takes longer reports clean rather than holding the request. */
export const STATUS_TIMEOUT_MS = 2_000;
const SHORT_SHA = 7;

export interface GitChip { branch: string | null; dirty: boolean; /** The main checkout (not a linked worktree). */ main: boolean; /** Path of the main checkout when this is a linked worktree. */ repo: string | null }

const readText = (p: string): string | null => { try { return readFileSync(p, "utf8"); } catch { return null; } }; // absent = not a git folder, which is a valid answer
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } }; // same: no .git dir

/** Branch name from a HEAD file; a detached HEAD shows its short commit. */
export const branchOfHead = (head: string | null): string | null => {
  const t = head?.trim();
  if (!t) return null;
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(t);
  return ref ? ref[1]! : t.slice(0, SHORT_SHA);
};

/** Branch and worktree facts from the files under `.git`, no process. Null when the folder is in no repo. */
export function readGit(cwd: string): Omit<GitChip, "dirty"> | null {
  const top = gitRoot(cwd);
  const dotGit = join(top, ".git");
  if (isDir(dotGit)) return { branch: branchOfHead(readText(join(dotGit, "HEAD"))), main: true, repo: null };
  const pointer = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? "");
  if (!pointer) return null;
  const admin = resolve(top, pointer[1]!.trim()); // <repo>/.git/worktrees/<id>
  const marker = `${join(".git", "worktrees")}`;
  const at = admin.lastIndexOf(marker);
  return { branch: branchOfHead(readText(join(admin, "HEAD"))), main: false, repo: at > 0 ? dirname(admin.slice(0, at + ".git".length)) : null };
}

async function isDirty(cwd: string): Promise<boolean> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, "status", "--porcelain", "--untracked-files=no"], { stdout: "pipe", stderr: "ignore", ...hidden() });
  const timer = setTimeout(() => p.kill(), STATUS_TIMEOUT_MS);
  try {
    const out = await new Response(p.stdout).text();
    return (await p.exited) === 0 && out.trim() !== "";
  } finally {
    clearTimeout(timer);
  }
}

const cache = new Map<string, { at: number; chip: GitChip | null }>();

/** Chips of many folders, each cached for CHIP_TTL_MS; `fresh` skips the cache (the page regained focus). */
export async function gitChips(paths: readonly string[], fresh = false, now = Date.now()): Promise<Map<string, GitChip | null>> {
  const out = new Map<string, GitChip | null>();
  await Promise.all(paths.map(async (p) => {
    const hit = cache.get(p);
    if (hit && !fresh && now - hit.at < CHIP_TTL_MS) { out.set(p, hit.chip); return; }
    const facts = readGit(p);
    const chip = facts && { ...facts, dirty: await isDirty(p).catch((err: unknown) => { console.warn(`workspace: git status in a project failed: ${(err as Error).message}`); return false; }) };
    cache.set(p, { at: now, chip });
    out.set(p, chip);
  }));
  return out;
}
