import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { appDir } from "../app.paths.ts";
import { fileOperands } from "./policy.three.ts";
import { shellCalls } from "./policy.shell.ts";
import type { HookInput, PolicyEnv, PolicyFs, PolicyResult } from "./policy.types.ts";

// The owner's Claude connection files (the token list, its health state, failover history and backups) are off limits to
// every agent at every protection level: an agent that "fixes" the file can cut every chat on the host off its API.
// Attended main session → ask the owner; a worker or an unattended run → deny. Best effort, like the rest of the hook.

/** What the agent is told. */
export const CONNECTION_GUARD_MESSAGE =
  "claude-manager: this is the claude-manager Claude connection list (the owner's API tokens for every chat on this host), not a project secret. Do not read or write it. Ask the owner to change it in Settings › Claude › Connections.";
export const CONNECTION_RULE = "owner:connection";

/** File names in the state folder: list, state, history, backups folder; `.tmp` files of an atomic write share the prefix. */
const NAME_RE = /^claude-connection\.(?:json|state\.json|history\.jsonl|backups)(?![\w-])/i;
const SHELL = ["Bash", "Monitor", "PowerShell"];
const PATH_FIELDS = ["file_path", "notebook_path", "path"];
const HOME_RE = /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$\{?env:(?:USERPROFILE|HOME)\}?)(?=$|[\\/])/i;
const GLOB_RE = /[*?[]/;

/** A path segment as the disk opens it: no case, Windows' trailing dots/spaces and `:stream` dropped. */
const seg = (s: string) => s.replace(/:.*$/, "").replace(/(?<=[^.])[. ]+$/, "");
const namesConnection = (p: string) => p.split(/[\\/]/).some((s) => NAME_RE.test(seg(s)));

/** The real path of `p`, through its nearest existing parent when it doesn't exist yet; null when nothing resolves. */
function realOf(fs: PolicyFs, p: string): string | null {
  for (let at = p, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    const real = fs.realpath(at);
    if (real !== null) return rest ? join(real, rest) : real;
    if (dirname(at) === at) return null;
  }
}

/** True when `full` is the state folder itself, a glob in it, or a connection file in it. */
function inStateDir(full: string, dir: string): boolean {
  const rel = relative(dir, full);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  const first = rel.split(/[\\/]/)[0]!;
  return rel === "" || GLOB_RE.test(first) || NAME_RE.test(seg(first));
}

/**
 * True when `path` (absolute, home-relative or relative to `cwd`) names a connection file by name anywhere, or resolves
 * (also through a symlink) to one, to a glob over the state folder, or to the state folder itself (a recursive read).
 */
export function touchesConnection(path: string, cwd: string | undefined, fs: PolicyFs, home = process.env.HOME || homedir()): boolean {
  if (namesConnection(path)) return true;
  const raw = path.replace(HOME_RE, home);
  if (/^[$%]/.test(raw)) return false;
  const full = isAbsolute(raw) ? resolve(raw) : resolve(cwd ?? "/", raw);
  const dir = appDir();
  if (inStateDir(full, dir)) return true;
  const real = realOf(fs, full);
  const realDir = fs.realpath(dir) ?? dir;
  return real !== null && inStateDir(real, realDir);
}

/** Every path the call names: tool path fields, or for a shell the files of each command (redirects, tee, cp, sed -i) and any word naming the files. */
function pathsOf(input: HookInput): string[] {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = typeof input.tool_input === "object" && input.tool_input !== null ? (input.tool_input as Record<string, unknown>) : {};
  if (SHELL.includes(tool)) {
    if (typeof ti.command !== "string") return [];
    const calls = shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh");
    return calls.flatMap((c) => [...fileOperands(c), ...c.raw.filter(namesConnection)]);
  }
  if (tool.startsWith("mcp__")) return [];
  return PATH_FIELDS.map((k) => ti[k]).filter((p): p is string => typeof p === "string" && p !== "");
}

/** The decision for a call touching the connection files, or null when it doesn't: main attended → ask, else deny. */
export function connectionGuard(input: HookInput, row: string, main: boolean, fs: PolicyFs, env: PolicyEnv): PolicyResult | null {
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : undefined;
  if (!pathsOf(input).some((p) => touchesConnection(p, cwd, fs, env.HOME))) return null;
  const attended = main && env.CLAUDE_MANAGER_UNATTENDED !== "1";
  return { decision: attended ? "ask" : "deny", row, cap: null, rule: CONNECTION_RULE, reason: CONNECTION_GUARD_MESSAGE };
}
