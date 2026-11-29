// Remote URL pinning for owner orders (v1.0.0): an order records the repo's push URLs when it is written, and a push it
// covers must still go to the recorded URL, so a worker's `git remote set-url origin <elsewhere>` makes the push ask.
// Reads the config files directly (no git spawn: hook fast path): the global ones (`$XDG_CONFIG_HOME/git/config`,
// default ~/.config/git/config, then ~/.gitconfig) and the repo's config + config.worktree. Userinfo is stripped, so no
// credential is ever stored. `[include]`/`[includeIf]` files are followed (readConfigFile). Limit: the system config
// (/etc/gitconfig) and GIT_CONFIG_* env are not read.
import { dirname, join, resolve } from "node:path";
import type { PolicyFs } from "./policy.types.ts";

type GitFs = Pick<PolicyFs, "readText" | "lexists">;
/** Section key (`remote.origin`, `branch.main`, `url.<base>`, `remote`) -> key (lowercase) -> values in file order. */
type GitConfig = Map<string, Map<string, string[]>>;

/** `scheme://user:pass@host/…` -> `scheme://host/…`; scp-like `user@host:path` -> `host:path`. */
export const stripUserinfo = (url: string): string =>
  url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1").replace(/^[^/:]*@(?=[^/:]*:)/, "");

/** A config value: quotes dropped, `\x` unescaped, an unquoted `#`/`;` starts a comment. */
function configValue(v: string): string {
  let out = "", quoted = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if (c === '"') quoted = !quoted;
    else if (c === "\\" && i + 1 < v.length) out += v[++i];
    else if (!quoted && (c === "#" || c === ";")) break;
    else out += c;
  }
  return out.trim();
}

const HEAD_RE = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]\s*(.*)$/;
const KEY_RE = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/;

/** Minimal git-config reader: `[sec "sub"]` and old-style `[sec.sub]` headers, `key = value` lines; remote names lowercased. */
function parseConfig(text: string, cfg: GitConfig = new Map()): GitConfig {
  let sec: Map<string, string[]> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    const head = HEAD_RE.exec(line);
    if (head) {
      const name = head[1]!.toLowerCase();
      const sub = head[2]?.replace(/\\(.)/g, "$1");
      let key = sub === undefined ? name : `${name}.${sub}`;
      if (key.startsWith("remote.")) key = key.toLowerCase();
      sec = cfg.get(key) ?? new Map();
      cfg.set(key, sec);
      line = head[3]!; // a key may follow the header on the same line
    }
    const kv = sec && !line.startsWith("#") && !line.startsWith(";") ? KEY_RE.exec(line) : null;
    if (!sec || !kv) continue;
    const k = kv[1]!.toLowerCase();
    sec.set(k, [...(sec.get(k) ?? []), configValue(kv[2] ?? "true")]);
  }
  return cfg;
}

/** The repo's git dir (worktree `.git` file followed) and common dir, walking up from `cwd`; null outside a repo. */
function gitDirs(fs: GitFs, cwd: string): { gitDir: string; commonDir: string } | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    const file = fs.readText(dotGit); // null for a directory (EISDIR) or nothing
    if (file !== null) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(file);
      if (!m) return null;
      const gitDir = resolve(dir, m[1]!);
      const common = fs.readText(join(gitDir, "commondir"))?.trim();
      return { gitDir, commonDir: common ? resolve(gitDir, common) : gitDir };
    }
    if (fs.lexists(dotGit)) return { gitDir: dotGit, commonDir: dotGit };
    if (dirname(dir) === dir) return null;
  }
}

/** `url` after the longest matching `url.<base>.pushInsteadOf` (plain urls only), else `insteadOf`, rewrite. */
function rewrite(cfg: GitConfig, url: string, push: boolean): string {
  for (const key of push ? ["pushinsteadof", "insteadof"] : ["insteadof"]) {
    let best = "", base = "";
    for (const [sec, kv] of cfg) {
      if (!sec.startsWith("url.")) continue;
      for (const p of kv.get(key) ?? []) if (url.startsWith(p) && p.length > best.length) [best, base] = [p, sec.slice(4)];
    }
    if (best) return base + url.slice(best.length);
  }
  return url;
}

export interface GitRemotes {
  /** Remote name (lowercase) -> where a push goes: its pushurl(s), else url(s), rewritten, userinfo stripped, space-joined. */
  remotes: Record<string, string>;
  /** The remote a bare `git push` uses: branch pushRemote, remote.pushDefault, branch remote, else `origin`. */
  defaultRemote: string;
}

type ConfigEnv = { HOME?: string; XDG_CONFIG_HOME?: string };

/**
 * The global config files git reads, in its order, from `env`'s HOME/XDG_CONFIG_HOME (an empty one counts as unset);
 * null when one is relative: git would resolve it against its own cwd, which the hook can't know.
 */
function globalConfigs(env: ConfigEnv): string[] | null {
  const home = env.HOME || undefined, xdgEnv = env.XDG_CONFIG_HOME || undefined;
  if ([home, xdgEnv].some((p) => p !== undefined && !p.startsWith("/"))) return null;
  const xdg = xdgEnv ?? (home && join(home, ".config"));
  return [xdg && join(xdg, "git", "config"), home && join(home, ".gitconfig")].filter((p): p is string => !!p);
}

const isInclude = (sec: string) => sec === "include" || sec.startsWith("includeif.");
/** Nesting limit for `include.path` (git's own is 10; deeper here means unknown, so the push asks). */
const MAX_INCLUDE_DEPTH = 5;

/**
 * Reads `path` and the files its `include.path`/`includeIf.<cond>.path` name (recursively) into `cfg`. includeIf
 * conditions are not evaluated: every one is followed, a superset that can only add rewrite rules (more asks). A
 * missing file is skipped, as git does; false when a file exists but can't be read, a path can't be resolved (`~user/`,
 * `~/` without HOME), the nesting passes MAX_INCLUDE_DEPTH or loops: the URLs are then unknown.
 */
function readConfigFile(fs: GitFs, path: string, cfg: GitConfig, home: string | undefined, stack: string[] = []): boolean {
  if (stack.includes(path) || stack.length > MAX_INCLUDE_DEPTH) return false;
  let text: string | null;
  try {
    text = fs.readText(path); // throws on EACCES and the like (nodePolicyFs orNull): the file exists but is unreadable
  } catch {
    return false; // not swallowed: false makes the URLs unknown, so the push asks
  }
  if (text === null) return !fs.lexists(path);
  const own = parseConfig(text);
  for (const [sec, kv] of own) {
    const into = cfg.get(sec) ?? new Map<string, string[]>();
    cfg.set(sec, into);
    for (const [k, vs] of kv) into.set(k, [...(into.get(k) ?? []), ...vs]);
  }
  for (const [sec, kv] of own) {
    if (!isInclude(sec)) continue;
    for (const p of kv.get("path") ?? []) {
      if (p.startsWith("~") && !(p.startsWith("~/") && home)) return false;
      const target = p.startsWith("~/") ? join(home!, p.slice(2)) : resolve(dirname(path), p);
      if (!readConfigFile(fs, target, cfg, home, [...stack, path])) return false;
    }
  }
  return true;
}

/**
 * The push URLs of the repo containing `cwd`, read from the global and repo config files and the files they include;
 * null outside a repo, when HOME/XDG_CONFIG_HOME is relative or a config file can't be read (readConfigFile), since
 * the URLs are then unknown.
 */
export function readGitRemotes(
  fs: GitFs, cwd: string, env: ConfigEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
): GitRemotes | null {
  const dirs = gitDirs(fs, cwd);
  const globals = globalConfigs(env);
  if (!dirs || !globals) return null;
  const cfg: GitConfig = new Map();
  // ponytail: config.worktree is read even without extensions.worktreeConfig; at worst a needless ask
  const files = [...globals, join(dirs.commonDir, "config"), join(dirs.gitDir, "config.worktree")];
  if (!files.every((p) => readConfigFile(fs, p, cfg, env.HOME || undefined))) return null;
  const remotes: Record<string, string> = {};
  for (const [sec, kv] of cfg) {
    if (!sec.startsWith("remote.")) continue;
    const push = kv.get("pushurl") ?? [];
    const urls = push.length ? push.map((u) => rewrite(cfg, u, false)) : (kv.get("url") ?? []).map((u) => rewrite(cfg, u, true));
    if (urls.length) remotes[sec.slice(7)] = urls.map(stripUserinfo).join(" ");
  }
  const head = fs.readText(join(dirs.gitDir, "HEAD"))?.trim() ?? "";
  const branch = head.startsWith("ref: refs/heads/") ? cfg.get(`branch.${head.slice(16)}`) : undefined;
  const last = (v: string[] | undefined) => v?.at(-1);
  const defaultRemote = last(branch?.get("pushremote")) ?? last(cfg.get("remote")?.get("pushdefault")) ?? last(branch?.get("remote")) ?? "origin";
  return { remotes, defaultRemote: defaultRemote.toLowerCase() };
}

/**
 * Whether `ref` (as written in the push) names a tag of the repo containing `cwd`: a loose `refs/tags/<ref>` or a
 * packed-refs line. No git spawn. A tag and a branch of the same name count as a tag (the stricter reading).
 */
export function isTagRef(fs: GitFs, cwd: string, ref: string): boolean {
  const name = ref.replace(/^refs\/tags\//, "");
  if (!name || name.includes("..") || name.startsWith("/") || name.includes("\0")) return false;
  const dirs = gitDirs(fs, cwd);
  if (!dirs) return false;
  if (fs.lexists(join(dirs.commonDir, "refs", "tags", name))) return true;
  const packed = fs.readText(join(dirs.commonDir, "packed-refs")) ?? "";
  return packed.split("\n").some((l) => l.trimEnd().endsWith(` refs/tags/${name}`));
}

/**
 * True when the push to `target` (or the default remote) from `cwd` still goes where it went when the order was
 * written: the remote is in `recorded` and its current URL equals the recorded one. Missing anything: false.
 */
export function remotePinned(fs: GitFs, recorded: Record<string, string> | undefined, cwd: string | undefined, target: string | undefined): boolean {
  const cur = recorded && cwd ? readGitRemotes(fs, cwd) : null;
  if (!cur || !recorded) return false;
  const name = (target ?? cur.defaultRemote).toLowerCase();
  return Object.hasOwn(cur.remotes, name) && Object.hasOwn(recorded, name) && recorded[name] === cur.remotes[name];
}
