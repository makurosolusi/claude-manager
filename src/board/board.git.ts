import { GIT_CACHE_MS, GIT_CMD_TIMEOUT_MS, type BoardGit } from "./board.types.ts";

// Git debt of a working directory for the Work board: unpushed commits, unreleased commits and added TODO lines.
// Async, cached per cwd, every git call has a timeout; on any failure one log line and null (no git debt).

const DIFF_MAX_BYTES = 1_000_000;
const TODO_ADDED = /^\+(?!\+\+).*\b(?:TODO|FIXME)\b/;
const CHANGELOG_FILE = "CHANGELOG.md";
const UNRELEASED_HEADING = /^##\s*\[unreleased\]/i;

const cache = new Map<string, { at: number; value: BoardGit | null }>();

interface GitRun {
  code: number;
  out: string;
}

/** Run `git args` in `cwd`; throws on spawn failure or timeout, returns the exit code otherwise. Output is cut at `cap` bytes. */
async function git(cwd: string, args: string[], timeoutMs: number, cap = DIFF_MAX_BYTES): Promise<GitRun> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = proc.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > cap) {
        proc.kill();
        break;
      }
    }
    const code = await proc.exited;
    if (timedOut) throw new Error(`git ${args[0]} timed out after ${timeoutMs}ms`);
    return { code, out: Buffer.concat(chunks).toString("utf8") };
  } finally {
    clearTimeout(timer);
  }
}

/** Added TODO/FIXME lines in a unified diff. */
const countTodos = (diff: string): number => diff.split("\n").filter((l) => TODO_ADDED.test(l)).length;

/** Lines under `## [Unreleased]` in CHANGELOG.md up to the next heading; 0 when missing or empty. */
async function changelogUnreleased(cwd: string): Promise<number> {
  const file = Bun.file(`${cwd}/${CHANGELOG_FILE}`);
  if (!(await file.exists())) return 0;
  const lines = (await file.text()).split("\n");
  const from = lines.findIndex((l) => UNRELEASED_HEADING.test(l));
  if (from < 0) return 0;
  let n = 0;
  for (const l of lines.slice(from + 1)) {
    if (/^##\s/.test(l)) break;
    if (l.trim() && !/^###\s/.test(l)) n++;
  }
  return n;
}

async function read(cwd: string, timeoutMs: number): Promise<BoardGit> {
  const inside = await git(cwd, ["rev-parse", "--is-inside-work-tree"], timeoutMs);
  if (inside.code !== 0) throw new Error("not a git work tree");
  const upstream = await git(cwd, ["rev-parse", "--abbrev-ref", "@{u}"], timeoutMs);
  const noUpstream = upstream.code !== 0;
  let unpushed: number | null = null;
  if (!noUpstream) {
    const ahead = await git(cwd, ["rev-list", "--count", "@{u}..HEAD"], timeoutMs);
    unpushed = ahead.code === 0 ? Number(ahead.out.trim()) || 0 : null;
  }
  const tag = await git(cwd, ["describe", "--tags", "--abbrev=0"], timeoutMs);
  let unreleased: number;
  if (tag.code === 0) {
    const since = await git(cwd, ["rev-list", "--count", `${tag.out.trim()}..HEAD`], timeoutMs);
    unreleased = since.code === 0 ? Number(since.out.trim()) || 0 : 0;
  } else unreleased = await changelogUnreleased(cwd);
  const diff = await git(cwd, ["diff", "-U0", noUpstream ? "HEAD" : "@{u}"], timeoutMs);
  return { unpushed, noUpstream, unreleased, todo: diff.code === 0 ? countTodos(diff.out) : 0 };
}

/** Git debt of `cwd`, cached 60 s; null (after one `log` line) when git fails, times out or `cwd` is not a repo. */
export async function gitDebt(cwd: string, log: (line: string) => void, timeoutMs = GIT_CMD_TIMEOUT_MS): Promise<BoardGit | null> {
  const hit = cache.get(cwd);
  if (hit && Date.now() - hit.at < GIT_CACHE_MS) return hit.value;
  let value: BoardGit | null = null;
  try {
    value = await read(cwd, timeoutMs);
  } catch (e) {
    log(`board.git: no git debt for ${cwd}: ${e instanceof Error ? e.message : String(e)}`);
  }
  cache.set(cwd, { at: Date.now(), value });
  return value;
}

/** The cached git debt of `cwd` (sync); null when cold, expired or the last read failed. */
export function cachedGitDebt(cwd: string): BoardGit | null {
  const hit = cache.get(cwd);
  return hit && Date.now() - hit.at < GIT_CACHE_MS ? hit.value : null;
}

/** Forget every cached entry (tests). */
export const clearGitDebtCache = (): void => cache.clear();
