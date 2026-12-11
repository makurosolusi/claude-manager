import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gitRoot } from "../claude/claude.paths.ts";
import { hidden } from "../machine/process.group.ts";
import { worktreeMerged } from "../projects/projects.merged.ts";

// Git chip of a sidebar row: branch, a dirty flag and whether the folder is a linked worktree (then `repo` is the main
// checkout, so the page can fold it under that project). Branch and repo come from files; only `dirty` spawns git, once
// per folder per CHIP_TTL_MS, and the page asks on load and on focus, never per row on a timer.

export const CHIP_TTL_MS = 30_000;
/** A `git status` that takes longer reports clean rather than holding the request. */
export const STATUS_TIMEOUT_MS = 2_000;
const SHORT_SHA = 7;

export interface GitChip { branch: string | null; dirty: boolean; /** The main checkout (not a linked worktree). */ main: boolean; /** Path of the main checkout when this is a linked worktree. */ repo: string | null;
  /** Linked worktrees only: its work is already in the repo's default branch (or its branch is gone); null for a main checkout. */ merged?: boolean | null }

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
export function readGit(cwd: string): Omit<GitChip, "dirty" | "merged"> | null {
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

/** `fresh` (the page regained focus) re-reads only chips older than this. */
export const FRESH_MIN_AGE_MS = 5_000;
/** At most this many `git status` processes at once, across all requests. */
export const GIT_CONCURRENCY = 6;
/** Folders asked about per request; the known-projects list is capped near this anyway. */
export const MAX_CHIP_PATHS = 200;

const cache = new Map<string, { at: number; chip: GitChip | null }>();
const inflight = new Map<string, Promise<GitChip | null>>();
let running = 0;
const waiting: (() => void)[] = [];

/** Runs `fn` when one of the GIT_CONCURRENCY slots is free. */
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= GIT_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function readChip(p: string, now: number): Promise<GitChip | null> {
  const facts = readGit(p);
  const dirty = facts ? await limited(() => isDirty(p)).catch((err: unknown) => { console.warn(`workspace: git status in a project failed: ${(err as Error).message}`); return false; }) : false;
  const merged = facts && !facts.main && facts.repo ? await limited(() => worktreeMerged(p, facts.repo!)).catch((err: unknown) => { console.warn(`workspace: merge check of a worktree failed: ${(err as Error).message}`); return null; }) : null;
  const chip = facts && { ...facts, dirty, merged };
  cache.set(p, { at: now, chip });
  return chip;
}

/** Chips of many folders (the first MAX_CHIP_PATHS), each cached for CHIP_TTL_MS; `fresh` re-reads those older than FRESH_MIN_AGE_MS. Concurrent asks for one folder share one read. */
export async function gitChips(paths: readonly string[], fresh = false, now = Date.now()): Promise<Map<string, GitChip | null>> {
  const out = new Map<string, GitChip | null>();
  await Promise.all(paths.slice(0, MAX_CHIP_PATHS).map(async (p) => {
    const hit = cache.get(p);
    if (hit && now - hit.at < (fresh ? FRESH_MIN_AGE_MS : CHIP_TTL_MS)) { out.set(p, hit.chip); return; }
    let read = inflight.get(p);
    if (!read) {
      read = readChip(p, now).finally(() => inflight.delete(p));
      inflight.set(p, read);
    }
    out.set(p, await read);
  }));
  return out;
}

/** Test hook: how many git processes run now (never above GIT_CONCURRENCY). */
export const gitRunning = (): number => running;
