import { basename, isAbsolute, join, relative, sep } from "node:path";
import { otherAgents } from "./policy.eval.agents.ts";
import { absDir, isControlPath, isSecretPath, underAppDir } from "./policy.eval.paths.ts";
import type { ExtraPath, PolicyEnv, PolicyFs, PolicySnapshot } from "./policy.types.ts";

// A row's `extraPaths` (policy.extrapaths.ts) for `decide`'s in-scope check. Hook fast path: node built-ins only.

/** Dated backups next to a file (`<file>.bak-YYYY-MM-DD[-n]`, repeated) are matched as the file itself. */
const BACKUP_RE = /(?:\.bak-\d{4}-\d{2}-\d{2}(?:-\d+)?)+$/;
/** Claude Code's credentials and state files, and their backups (`.claude.json.backup.1`): prefix match. */
const EXCLUDED_PREFIXES = [".credentials.json", ".claude.json"];
/** Common credential files by name, wherever they are. */
const EXCLUDED_NAMES = [".npmrc", ".netrc", ".pypirc"];
/** Under HOME: Claude Code's backups and the usual credential stores. */
const EXCLUDED_HOME = [".claude/backups", ".config/gh", ".kube", ".docker/config.json", ".aws", ".ssh", ".gnupg"];
const CONFIG_DIR = ".claude";
/** The only names a `.claude` dir outside HOME's may expose: its CLAUDE.md files (agents, hooks and settings stay out). */
const MEMORY_NAMES = ["claude.md", "claude.local.md"];
const APP_DIR_NAME = ".claude-manager";

/** Claude Code's config dir: an absolute `CLAUDE_CONFIG_DIR`, else `<home>/.claude` (the rule of `claudeDir()` in app.paths.ts, replicated to keep the hook light). */
function configDir(env: PolicyEnv, home: string): string {
  return absDir(env.CLAUDE_CONFIG_DIR) ?? join(home, CONFIG_DIR);
}

/** The canonical `CLAUDE_CONFIG_DIR` for `inExtraPaths`; null when it is unset or there is no HOME. */
export function canonicalConfigDir(env: PolicyEnv, home: string | null, fs: PolicyFs): string | null {
  const d = home ? absDir(env.CLAUDE_CONFIG_DIR) : null;
  return d ? fs.realpath(d) ?? d : null;
}

/** Secrets, Claude Code settings/MCP config (Settings API), state and credential files, claude-manager's own dir. */
function excluded(p: string, fs: PolicyFs): boolean {
  const base = basename(p).toLowerCase();
  return isSecretPath(p) || isControlPath(p) || EXCLUDED_PREFIXES.some((x) => base.startsWith(x)) || EXCLUDED_NAMES.includes(base) ||
    underAppDir([], [p], fs);
}

/**
 * `insideProject`'s protected names for an extraPaths hit: no `.git` segment anywhere (hooks run code), and no `.claude`
 * segment except HOME's own config dir or a CLAUDE.md file directly in it. `rel` is the path under HOME, or null.
 */
function protectedName(p: string, rel: string | null): boolean {
  const segs = (rel ?? p).toLowerCase().split(sep).filter(Boolean);
  if (segs.includes(".git")) return true;
  const start = rel !== null && segs[0] === CONFIG_DIR ? 1 : 0;
  const i = segs.indexOf(CONFIG_DIR, start);
  return i >= 0 && !(i === segs.length - 2 && MEMORY_NAMES.includes(segs.at(-1)!));
}

/** HOME-relative hard exclusions: the app dir, backups, credential stores and the agent files claude-manager installs. */
function homeExcluded(rel: string, managed: readonly string[]): boolean {
  const r = rel.toLowerCase();
  const under = (d: string) => r === d || r.startsWith(`${d}/`);
  if (under(APP_DIR_NAME) || EXCLUDED_HOME.some(under)) return true;
  const agents = `${CONFIG_DIR}/agents/`;
  return r.startsWith(agents) && managed.some((name) => r === `${agents}${name.toLowerCase()}.md`);
}

/**
 * True when the canonical `target` (symlinks and `..` already resolved) matches one of the row's globs, tested as the
 * absolute path and, under `home` (canonical), as `~/<rel>`. The hard exclusions win over any glob; `managed` are the
 * role names whose `~/.claude/agents/<name>.md` claude-manager installs. No HOME: nothing matches.
 */
export function inExtraPaths(target: string | null, entries: ExtraPath[] | undefined, home: string | null, fs: PolicyFs, managed: readonly string[] = [], cfgDir: string | null = null): boolean {
  if (!target || !entries?.length || !home) return false;
  const plain = target.replace(BACKUP_RE, "");
  if (excluded(target, fs) || excluded(plain, fs)) return false;
  const forms = [plain];
  const rawRel = relative(home, plain);
  const homeRel = rawRel && !rawRel.startsWith("..") && !isAbsolute(rawRel) ? rawRel : null;
  // A CLAUDE_CONFIG_DIR elsewhere reads as `~/.claude`, so the `~/.claude/...` globs and hard exclusions follow it.
  const cfgRel = cfgDir ? relative(cfgDir, plain) : "";
  const rel = cfgDir && cfgRel && !cfgRel.startsWith("..") && !isAbsolute(cfgRel) ? join(CONFIG_DIR, cfgRel) : homeRel;
  // `~/.claude-manager` stays control even when CLAUDE_MANAGER_HOME points the app dir elsewhere.
  if (rel !== null && homeExcluded(rel, managed)) return false;
  if (protectedName(plain, rel)) return false;
  if (rel !== null) forms.push(`~/${rel}`);
  return entries.some((e) => {
    const re = new RegExp(e.re);
    return forms.some((f) => re.test(f));
  });
}

/**
 * True when the row's agent can only be the user's own: `~/.claude/agents/<row>.md` (what `claude-manager install` writes)
 * is a regular file, and no project or managed agent exists (`otherAgents`). The project dir must be known: a cwd alone
 * moves with every `cd`. A failed check is false.
 */
export function ownAgent(row: string, snap: PolicySnapshot, env: PolicyEnv, cwd: string | undefined, fs: PolicyFs): boolean {
  const home = absDir(env.HOME);
  const project = [absDir(snap.projectDir), absDir(env.CLAUDE_PROJECT_DIR)].filter((d) => d !== undefined);
  if (!home || !project.length || env.CLAUDE_MANAGER_CONFIG_UNTRUSTED) return false;
  const userDir = configDir(env, home); // user scope follows CLAUDE_CONFIG_DIR
  try {
    if (fs.info(join(userDir, "agents", `${row}.md`))?.kind !== "file") return false;
    const realUser = fs.realpath(userDir);
    // HOME's own `.claude`, also when it links elsewhere (dotfiles); a project `.claude` that links to it doesn't count.
    const userHome = userDir === join(home, CONFIG_DIR) ? fs.realpath(home) : null;
    return !otherAgents(cwd ? [...project, cwd] : project, (d) => d === userHome || join(d, CONFIG_DIR) === realUser, fs);
  } catch (err) {
    // An agent dir that can't be read (EACCES): not shown to be ours. Name only: the message holds a path.
    process.stderr.write(`claude-manager hook: agent file check failed (${(err as Error).name}); ${row} is not trusted\n`);
    return false;
  }
}

/** True unless `row` has `extraPaths` and its agent could be someone else's (`ownAgent`): then the call runs as `unknown`. */
export function agentBound(row: string, snap: PolicySnapshot, env: PolicyEnv, cwd: string | undefined, fs: PolicyFs): boolean {
  if (!snap.extraPaths || !Object.hasOwn(snap.extraPaths, row) || !snap.extraPaths[row]!.length) return true;
  return ownAgent(row, snap, env, cwd, fs);
}
