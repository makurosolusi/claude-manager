import { basename, dirname, isAbsolute, join } from "node:path";
import type { PolicyFs } from "./policy.types.ts";

// Whether any agent file outside the user's own could define a row's agent, so that `agent_type` isn't proof of who runs.
// Deliberately no parsing: Claude Code takes the identity from frontmatter, and three attempts to read it as Claude Code
// does could be bypassed. One entry anywhere in a project or managed agents dir is enough.
// Docs read 2026-11-30 (code.claude.com/docs/en/sub-agents, /permissions, /worktrees): `.claude/agents/` is scanned
// recursively, from the cwd upwards; order is managed, `--agents`, project, user, plugin. A worktree without
// `.claude/agents` loads the main checkout's. Plugin agents are named `plugin:name` and rank last. Not visible to a hook,
// so not checked: `--agents`, `--add-dir`/`/add-dir` directories (a subfolder of the project too), and a directory the
// session moved to with `/cd` once the cwd has moved on. Hook fast path: runs only for rows with `extraPaths` and prompts.

/** Where an administrator puts managed agents (macOS, Linux, Windows). The paths are not from the pages above. */
const MANAGED_DIRS = ["/Library/Application Support/ClaudeCode", "/etc/claude-code", "C:\\Program Files\\ClaudeCode"].filter(isAbsolute);
/** A `.git` file holds one path. */
const MAX_GIT_FILE_BYTES = 8192;

/** True when `<root>/.claude/agents` holds any entry, or can't be shown to be empty or absent (a symlink, not a directory). */
function hasAgents(root: string, fs: PolicyFs): boolean {
  let dir = root;
  for (const part of [".claude", "agents"]) {
    dir = join(dir, part);
    const info = fs.info(dir);
    if (info === null) return false;
    if (info.kind !== "dir") return true;
  }
  return fs.listDir(dir)?.length !== 0;
}

/** The content of a small regular file without its final newline; undefined for anything else. */
function smallFile(path: string, fs: PolicyFs): string | undefined {
  const info = fs.info(path);
  if (info?.kind !== "file" || info.size > MAX_GIT_FILE_BYTES) return undefined;
  return fs.readText(path)?.replace(/\r?\n$/, "");
}

/**
 * The main checkout of a linked worktree, null when `dir` (canonical) has no `.git` file; undefined when the file isn't
 * proven to be a worktree git made: an absolute, canonical `<main>/.git/worktrees/<name>` whose `commondir` is that `.git`
 * and whose `gitdir` names this file back. A submodule, a relative gitdir or a hand-written file is not proof.
 */
function mainCheckout(dir: string, fs: PolicyFs): string | null | undefined {
  const file = join(dir, ".git");
  const info = fs.info(file);
  if (info === null || info.kind === "dir") return null;
  const gitdir = /^gitdir: (\/[^\r\n]+)$/.exec(smallFile(file, fs) ?? "")?.[1];
  if (!gitdir || fs.realpath(gitdir) !== gitdir) return undefined; // a symlink, `..` or a trailing slash, or missing
  const common = dirname(dirname(gitdir));
  if (basename(dirname(gitdir)) !== "worktrees" || basename(common) !== ".git") return undefined; // bare, or a submodule's
  const declared = smallFile(join(gitdir, "commondir"), fs);
  if (declared !== "../.." && declared !== common) return undefined;
  return smallFile(join(gitdir, "gitdir"), fs) === file ? dirname(common) : undefined;
}

/**
 * True when an agent other than the user's own could be loaded: from a start dir, its ancestors or their main checkout, or
 * the managed dirs. `isUserRoot` names the directories whose `.claude` is the user's own config dir. Throws when a
 * directory can't be listed; the caller counts that too.
 */
export function otherAgents(starts: string[], isUserRoot: (dir: string) => boolean, fs: PolicyFs): boolean {
  const seen = new Set<string>();
  const walk = (from: string): boolean => {
    const real = fs.realpath(from);
    if (real === null) return true;
    for (let d = real; !seen.has(d); d = dirname(d)) {
      seen.add(d);
      if (!isUserRoot(d) && hasAgents(d, fs)) return true;
      const main = mainCheckout(d, fs);
      if (main === undefined || (main !== null && walk(main))) return true;
    }
    return false;
  };
  return starts.some(walk) || MANAGED_DIRS.some((d) => hasAgents(d, fs));
}
