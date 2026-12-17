import { readFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir, home } from "../app.paths.ts";
import { absDir } from "./policy.eval.paths.ts";
import { shellCalls } from "./policy.shell.ts";
import { sendAuditCommand } from "./policy.telegram.photo.ts";
import { deletesFolder } from "./policy.three.ts";
import type { HookInput } from "./policy.types.ts";
import { commandSummary, redactSecrets } from "./secret.redact.ts";

// What one audit line says about the call beyond its decision (v3.13.0), at the level the owner chose (`logDetail`).
// Hook fast path: node built-ins and the policy's own parsers only (no config store, no sqlite).

export const LOG_DETAILS = ["full", "basic", "off"] as const;
/** full: paths and a redacted command · basic: names only, no command · off: none of it (before v3.13.0). */
export type LogDetail = (typeof LOG_DETAILS)[number];
export const DEFAULT_LOG_DETAIL: LogDetail = "full";
/** Characters of a shell command kept; also bounds every other field, so one audit line stays a single small write. */
export const COMMAND_MAX = 200;
const NAME_MAX = 64;
const SHELL_TOOLS = ["Bash", "Monitor", "PowerShell"]; // policy.eval's SHELL_TOOLS; not imported to keep this module free of the evaluator
const PATH_FIELDS = ["file_path", "notebook_path", "path"];

/** Every field is optional: a line has what the call had. Stored as JSON in `policy_decisions.detail`. */
export interface AuditDetail {
  /** The project folder: absolute (full) or its name (basic). */
  project?: string;
  /** The agent's own name when the row is not it (an agent the policy did not know is row "unknown"). */
  agent?: string;
  /** The full tool name; the row's `tool` cuts MCP tools to their server. */
  tool?: string;
  /** The host manager the session runs under. */
  manager?: string;
  /** File or folder: relative inside the project, `~/…` under HOME, else absolute; basic keeps the last name only. For the web, the host. */
  target?: string;
  /** Shell command, secrets redacted, one line, at most COMMAND_MAX characters; full only. */
  command?: string;
}
export const DETAIL_KEYS: readonly (keyof AuditDetail)[] = ["project", "agent", "tool", "manager", "target", "command"];

/** True for a value `logDetail` may take. */
export const isLogDetail = (v: unknown): v is LogDetail => LOG_DETAILS.some((l) => l === v);

/**
 * `logDetail` from config.json, read directly (the hook can't load the config store). Missing, unknown or unreadable =
 * the default, as the config store reads it, so the hook and the page always agree; `doctor` warns about a bad value.
 */
export function readLogDetail(path = join(appDir(), "config.json")): LogDetail {
  let raw: unknown;
  try {
    raw = (JSON.parse(readFileSync(path, "utf8")) as { logDetail?: unknown }).logDetail;
  } catch {
    return DEFAULT_LOG_DETAIL; // missing or torn file: the page reads the same default (doctor reports a broken config)
  }
  return isLogDetail(raw) ? raw : DEFAULT_LOG_DETAIL;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = NAME_MAX): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const cut = (s: string) => (s.length > COMMAND_MAX ? `…${s.slice(-(COMMAND_MAX - 1))}` : s); // a path keeps its end

/** `p` as the owner reads it: relative inside `project`, `~/…` under HOME, else absolute. */
export function shownPath(p: string, project: string | undefined, cwd: string | undefined): string {
  const abs = resolve(cwd ?? project ?? sep, p);
  if (project) {
    const rel = relative(project, abs);
    if (rel === "") return ".";
    if (!rel.startsWith("..") && !isAbsolute(rel)) return rel;
  }
  const h = home();
  return h && h !== sep && (abs === h || abs.startsWith(`${h}${sep}`)) ? `~${abs.slice(h.length)}` : abs;
}

/** What the call touches, as named in its input: a file path, a folder `rm -r` deletes, a web host or an agent type. */
function rawTarget(tool: string, ti: Record<string, unknown>): { path?: string; name?: string } {
  const path = PATH_FIELDS.map((k) => ti[k]).find((p): p is string => typeof p === "string" && p.length > 0);
  if (path) return { path };
  if (SHELL_TOOLS.includes(tool) && typeof ti.command === "string") {
    const del = shellCalls(ti.command).find(deletesFolder);
    const folder = del?.argv.slice(1).find((w) => !w.startsWith("-"));
    return folder ? { path: folder } : {};
  }
  if (typeof ti.url === "string") {
    try {
      return { name: new URL(ti.url).host }; // the host only: a query string can carry a token
    } catch {
      return {}; // not a URL: nothing safe to show
    }
  }
  return { name: str(ti.subagent_type) };
}

/** The detail of one hook call at `level`; null for "off". `row` is the policy row the decision used. */
export function auditDetail(input: HookInput, row: string, level: LogDetail, env: Record<string, string | undefined>): AuditDetail | null {
  if (level === "off") return null;
  const ti = isRecord(input.tool_input) ? input.tool_input : {};
  const tool = str(input.tool_name, 128) ?? "";
  const cwd = absDir(input.cwd);
  const project = absDir(env.CLAUDE_PROJECT_DIR) ?? cwd;
  const agent = str(input.agent_type);
  const { path, name } = rawTarget(tool, ti);
  const full = level === "full";
  const target = path ? (full ? cut(shownPath(path, project, cwd)) : basename(path)) : name;
  const shell = SHELL_TOOLS.includes(tool) && typeof ti.command === "string" ? ti.command : undefined;
  // `telegram send --text …` is the owner's message: only its length is stored, at every level.
  const sent = shell === undefined ? null : sendAuditCommand(shell, tool === "PowerShell" ? "ps" : "sh");
  const command = sent ?? (full && shell !== undefined ? commandSummary(shell, COMMAND_MAX) : undefined);
  // A path can carry a secret too (`/tmp/token=…`, a URL host with a login): target and project are redacted like the command.
  const d: AuditDetail = {
    project: project && redactSecrets(full ? cut(project) : basename(project)), agent: agent !== row ? agent : undefined, tool: tool || undefined,
    manager: str(env.CLAUDE_MANAGER_HOST_SESSION), target: target ? redactSecrets(target) : undefined, command: command || undefined,
  };
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) as AuditDetail;
}
