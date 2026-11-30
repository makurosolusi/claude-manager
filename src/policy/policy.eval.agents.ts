import { basename, dirname, join, resolve } from "node:path";
import type { PolicyFs } from "./policy.types.ts";

// Whether an agent file outside the user's own could define a row's agent, so that `agent_type` isn't proof of who runs.
// Docs read 2026-11-30 (code.claude.com/docs/en/sub-agents, /permissions, /worktrees): identity is the frontmatter `name`
// only (the filename need not match); `.claude/agents/` is scanned recursively, from the cwd up to the repository root;
// order is managed, `--agents`, project, user, plugin. A worktree without `.claude/agents` loads the main checkout's.
// Plugin agents are named `plugin:name` and rank last, so they can't shadow a user agent. `permissions.additionalDirectories`
// loads no agents. Not visible to a hook, so not checked: `--agents`, `--add-dir`/`/add-dir` directories, and a directory
// the session moved to with `/cd` once the cwd has moved on. Hook fast path: runs only for a row with `extraPaths`.

const AGENTS = [".claude", "agents"] as const;
/** Entries and depth read per check; more than that is refused, not skipped. */
const MAX_ENTRIES = 500;
const MAX_DEPTH = 8;
const MAX_FILE_BYTES = 256 * 1024;
/** Where an administrator puts managed agents, per platform. The paths are not from the pages above. */
const MANAGED_DIRS = ["/Library/Application Support/ClaudeCode", "/etc/claude-code"];

/** YAML 1.1 line breaks. A string, not a literal: Bun writes the escapes out as raw line breaks, which end a regex literal. */
const LINE_RE = new RegExp("\\r\\n|[\\n\\r\\u0085\\u2028\\u2029]");
const NAME_KEY_RE = /^\s*(["']?)name\1\s*:(.*)$/i;
/** A one-line name that can be read for certain: plain or simply quoted, no escapes, anchors, tags or flow syntax. */
const NAME_VALUE_RE = /^\s*(["']?)(\w[\w .-]*?)\1\s*(?:\s#.*)?$/;
/** A top-level line that could hold the key some other way (`"na\x6de": x`, `? name`, `{name: x}`, `<<: *a`, `&a name: x`). */
const ODD_KEY_RE = /^\s*["'?{[<&*!%|>]/;

/** True unless the file's text shows for certain that it does not define `row` (no frontmatter, or a plainly different name). */
export function mayDefine(text: string, row: string): boolean {
  const lines = text.replace(/^﻿/, "").split(LINE_RE);
  const open = lines.findIndex((l) => l.trim());
  if (open < 0 || !lines[open]!.trim().startsWith("---")) return false; // no frontmatter: documentation, not an agent
  if (lines[open]!.trim() !== "---") return true;
  const end = lines.findIndex((l, i) => i > open && /^---/.test(l));
  for (const line of lines.slice(open + 1, end < 0 ? undefined : end)) {
    const m = NAME_KEY_RE.exec(line);
    if (m) {
      const value = NAME_VALUE_RE.exec(m[2]!);
      if (!value || value[2]!.trim().toLowerCase() === row) return true;
    } else if (ODD_KEY_RE.test(line) && !/^\s/.test(line)) return true;
  }
  return false;
}

interface Scan { row: string; fs: PolicyFs; left: number; own: string | null }

/** True when a file under `dir` defines, or can't be shown not to define, the row. `own` is the user's agent file, skipped. */
function treeDefines(dir: string, s: Scan, depth = 0): boolean {
  if (depth > MAX_DEPTH) return true;
  const names = s.fs.listDir(dir);
  if (names === null) return true; // it was there a moment ago
  for (const name of names) {
    if (--s.left < 0) return true;
    const path = join(dir, name);
    if (path === s.own) continue;
    const info = s.fs.info(path);
    const isMd = /\.md$/i.test(name);
    if (isMd && basename(name).slice(0, -3).toLowerCase() === s.row) return true;
    if (info?.kind === "dir") {
      if (treeDefines(path, s, depth + 1)) return true;
    } else if (info?.kind === "file") {
      if (!isMd) continue;
      const text = info.size > MAX_FILE_BYTES ? null : s.fs.readText(path);
      if (text === null || mayDefine(text, s.row)) return true;
    } else if (isMd || info === null || info.kind === "link") return true; // a symlink, a pipe, or gone
  }
  return false;
}

/** `treeDefines` for `<root>/.claude/agents`; a symlink at either level is refused unless `follow` (the user's own setup). */
function rootDefines(root: string, s: Scan, follow = false): boolean {
  let dir = root;
  for (const part of AGENTS) {
    dir = join(dir, part);
    const info = s.fs.info(dir);
    if (info === null) return false;
    if (info.kind === "link" && follow) dir = s.fs.realpath(dir) ?? dir;
    else if (info.kind !== "dir") return true;
  }
  return treeDefines(dir, s);
}

/** The main checkout of a linked worktree (its `.git` is a file), null when `dir` is not one; undefined when it can't be told. */
function mainCheckout(dir: string, fs: PolicyFs): string | null | undefined {
  const info = fs.info(join(dir, ".git"));
  if (info === null || info.kind === "dir") return null;
  if (info.kind !== "file" || info.size > MAX_FILE_BYTES) return undefined;
  const gitdir = /^gitdir: (.+)$/m.exec(fs.readText(join(dir, ".git")) ?? "")?.[1]?.trim();
  if (!gitdir) return undefined;
  const m = /^(.*)\/worktrees\/[^/]+\/?$/.exec(resolve(dir, gitdir));
  return m ? dirname(m[1]!) : null; // no `worktrees/`: a submodule, which shares no agents
}

/**
 * True when an agent file other than the user's own `<userDir>/agents/<row>.md` could define `row`: anywhere under
 * `.claude/agents` of a start dir, its ancestors or their main checkout, in the managed dirs, or twice in the user's own
 * agents. Unreadable, oversized, too many or symlinked entries count. `userDir` is Claude Code's config dir (`~/.claude`).
 */
export function shadowed(row: string, starts: string[], userDir: string, fs: PolicyFs): boolean {
  const s: Scan = { row: row.toLowerCase(), fs, left: MAX_ENTRIES, own: null };
  const agents = join(userDir, AGENTS[1]);
  const realAgents = fs.realpath(agents);
  if (!realAgents) return true;
  const seen = new Set<string>();
  const walk = (from: string): boolean => {
    for (let d = fs.realpath(from) ?? from; !seen.has(d); d = dirname(d)) {
      seen.add(d);
      // The user's own agents, met on the way up from a project under HOME, are checked below.
      if (fs.realpath(join(d, ...AGENTS)) !== realAgents && rootDefines(d, s)) return true;
      const main = mainCheckout(d, fs);
      if (main === undefined || (main !== null && walk(main))) return true;
    }
    return false;
  };
  if (starts.some(walk) || MANAGED_DIRS.some((d) => rootDefines(d, s, true))) return true;
  // The user's own dir: a budget of its own, and only a second file with the same name counts.
  return treeDefines(realAgents, { ...s, left: MAX_ENTRIES, own: join(realAgents, `${row}.md`) });
}
