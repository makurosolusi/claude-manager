import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import type { Config } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { appendDecision, REASON_MAX, reasonProblem, RISKS, type Risk } from "../policy/decisions.log.ts";
import { decide } from "../policy/policy.eval.ts";
import { isSecretPath, nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { baseName, shellCalls } from "../policy/policy.shell.ts";
import { changesProtection, deletesFolder, pushes, touchesSecret } from "../policy/policy.three.ts";
import { asleepAt } from "../policy/policy.sleep.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import type { Approval, Approvals } from "./approvals.ts";
import { realOr } from "./host.sleep.ts";

// A manager answers an approval its own worker raised (owner order 2026-12-11; setting `managerApprovals`). Who the caller is
// comes from the layers before this one: the hook refuses `managers approve|deny` to any subagent (policy.three.ts), the API route
// takes the manager id from the caller's env and refuses a call with none. This file checks the rest, in this order:
// setting, approval, ownership, worker origin, policy, risk, sleep.

const ANSWER_BY = "manager:";
const PATH_FIELDS = ["file_path", "path", "notebook_path"];
const SHELL_TOOLS = ["Bash", "PowerShell", "Monitor"];
const FILE_TOOLS = ["Read", "Edit", "Write", "NotebookEdit", "Grep", "Glob", "LSP"];
const RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };
const SUMMARY_MAX = 200;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const refuse = (m: string): never => { throw new CliError(m, 1, "conflict"); };

export interface ManagerAnswerDeps {
  approvals: Approvals;
  loadConfig: () => Config | Promise<Config>;
  loadSnapshot: () => PolicySnapshot | null;
  /** The project dir of a host manager; undefined = not a manager of this host. */
  cwdOf: (managerId: string) => string | undefined;
  now?: () => Date;
  log?: (line: string) => void;
  /** The decision log writer; defaults to `appendDecision`. */
  record?: typeof appendDecision;
}

const worse = (a: Risk, b: Risk): Risk => (RANK[a] >= RANK[b] ? a : b);

/** Folders whose files steer the agent or the repo: a write there is never low. */
const SENSITIVE_DIR_RE = /(?:^|[\\/])\.(?:claude|git|github)(?:[\\/]|$)/;
const TEMP_DIRS = () => [tmpdir(), "/tmp", "/private/tmp"].map((t) => resolve(t));
const isSelect = (sql: string) => /^\s*select\b/i.test(sql) && !/;\s*\S/.test(sql) && !/\b(?:into|insert|update|delete|drop|alter|create|truncate|grant|copy|call|do|pg_read_file|lo_import|set)\b/i.test(sql);
const LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|::1|\/.*)$/;
const NO_FLAG_RE = /^-{1,2}(?:preload|config|require|eval|exec|env-file|import|loader|output|pre|ext-diff|textconv)\b|^-[a-z]*[ce]$/i;

/**
 * The only commands `managerApprovals: low` counts as low: inspection, and the project's own build/test/lint. Anything
 * else (other programs, network, interpreters, eval, writes) is at least medium. Each entry says whether one call's args pass.
 * Words are still checked for paths outside the project and temp folders, and redirects for sensitive folders.
 */
export const LOW_COMMANDS: Record<string, (args: string[]) => boolean> = {
  ...Object.fromEntries(["ls", "cat", "head", "tail", "wc", "grep", "egrep", "rg", "stat", "file", "du", "pwd", "echo", "printf", "sort", "uniq", "diff", "jq", "tree", "which", "basename", "dirname", "cd"]
    .map((c) => [c, (args: string[]) => !args.some((w) => /^--(?:pre|output)\b/.test(w))])),
  find: (args) => !args.some((w) => /^-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)$/.test(w)),
  git: ([sub = "", ...rest]) => ["status", "log", "diff", "show", "rev-parse", "ls-files", "blame"].includes(sub) && !rest.some((w) => NO_FLAG_RE.test(w) || /^--output/.test(w)),
  bun: ([sub = "", script = "", ...rest]) => (sub === "test" || (sub === "run" && ["typecheck", "lint", "build", "test", "check"].includes(script))) && !rest.some((w) => NO_FLAG_RE.test(w)),
  tsc: (args) => args.includes("--noEmit"),
  psql: (args) => {
    const sql = args.flatMap((w, i) => (w === "-c" || w === "--command" ? [args[i + 1] ?? ""] : []));
    const hosts = args.flatMap((w, i) => (w === "-h" || w === "--host" ? [args[i + 1] ?? ""] : w.startsWith("--host=") ? [w.slice(7)] : []));
    return sql.length === 1 && isSelect(sql[0]!) && hosts.every((h) => LOCAL_HOST_RE.test(h)) && !args.some((w) => /:\/\/|host=|^-[a-zA-Z]*[fl]$|^--file/.test(w));
  },
};
for (const pm of ["npm", "pnpm", "yarn"]) LOW_COMMANDS[pm] = ([sub = "", script = "", ...rest]) => (sub === "test" || (sub === "run" && ["test", "lint", "typecheck", "build", "check"].includes(script))) && !rest.some((w) => NO_FLAG_RE.test(w));

/** True when `word` points outside the project and the temp folders; words that are not paths read as inside. */
function outside(word: string, cwd: string, temps: string[]): boolean {
  const value = /^[^/=~]+=(.+)$/.exec(word)?.[1]; // `key=/abs`
  if (value !== undefined) return outside(value, cwd, temps) || isAbsolute(value) || value.startsWith("~");
  if (word.includes("://") || !/^[~/.]|\//.test(word)) return false;
  const abs = word.startsWith("~") ? resolve(homedir(), word.slice(1).replace(/^\//, "")) : resolve(cwd, word);
  return ![cwd, ...temps].some((root) => { const rel = relative(root, abs); return !rel.startsWith("..") && !isAbsolute(rel); });
}

export interface Assessment { risk: Risk; outsideProject: boolean; touchesSecrets: boolean }

/**
 * What the request does, from its tool and input alone (the manager's own `--risk` can only raise it): high = push, folder delete,
 * secrets, unreadable code or a change to the protection; low = an allowlisted command (LOW_COMMANDS) or a read/write of a file
 * inside the project and temp folders, none of it in .claude/.git/.github; medium = everything else.
 * ponytail: words are read as paths by shape; a script's own paths and `$VAR` words are not seen, so `$` words are medium.
 */
export function assess(a: Pick<Approval, "tool" | "input">, cwd: string, temps = TEMP_DIRS()): Assessment {
  const ti = a.input;
  const out = (risk: Risk, outsideProject = false, touchesSecrets = false): Assessment => ({ risk, outsideProject, touchesSecrets });
  if (SHELL_TOOLS.includes(a.tool)) {
    const calls = typeof ti.command === "string" ? shellCalls(ti.command, a.tool === "PowerShell" ? "ps" : "sh") : null;
    if (!calls || !calls.length || calls.some((c) => c.opaque)) return out("high");
    const secrets = calls.some(touchesSecret);
    if (secrets || calls.some((c) => pushes(c) || deletesFolder(c) || changesProtection(c, true, cwd))) return out("high", false, secrets);
    const words = (c: (typeof calls)[number]) => [...c.raw, ...c.ins, ...c.outs]; // raw keeps `KEY=/abs ls` and launchers
    const outsideProject = calls.some((c) => words(c).some((w) => outside(w, cwd, temps)));
    const known = calls.every((c) => LOW_COMMANDS[baseName(c.argv[0] ?? "")]?.(c.argv.slice(1)) === true && !c.raw.some((w) => /[$`]/.test(w)) && !c.outs.some((w) => SENSITIVE_DIR_RE.test(w)));
    return out(known && !outsideProject ? "low" : "medium", outsideProject);
  }
  if (FILE_TOOLS.includes(a.tool)) {
    const paths = [...PATH_FIELDS.map((k) => ti[k]), a.tool === "Glob" ? ti.pattern : undefined].filter((p): p is string => typeof p === "string");
    if (paths.some(isSecretPath)) return out("high", false, true);
    const outsideProject = paths.some((p) => outside(p, cwd, temps));
    const writes = ["Edit", "Write", "NotebookEdit"].includes(a.tool);
    return out(outsideProject || (writes && paths.some((p) => SENSITIVE_DIR_RE.test(p))) ? "medium" : "low", outsideProject);
  }
  return out("medium");
}
export const riskOf = (a: Pick<Approval, "tool" | "input">, cwd: string, temps?: string[]): Risk => assess(a, cwd, temps).risk;

/** An owner Block (a cell set to deny) on this call for any worker row; the hook enforces it first, this is the second look. */
function blocked(a: Approval, snap: PolicySnapshot, cwd: string, managerId: string): string | null {
  const input = { tool_name: a.tool, tool_input: a.input, cwd, agent_id: a.agentId };
  for (const row of ["", ...Object.keys(snap.matrix)]) {
    const r = decide({ ...input, ...(row ? { agent_type: row } : {}) }, snap, nodePolicyFs, { CLAUDE_MANAGER_HOST_SESSION: managerId });
    if (r.decision === "deny" && r.rule.startsWith("role:")) return r.rule;
  }
  return null;
}

/** One line for the log: the tool and the first line of its command or path, masked. */
function summaryOf(a: Approval): string {
  const raw = [a.input.command, a.input.file_path, a.input.path, a.input.url].find((v) => typeof v === "string") as string | undefined;
  return maskText(`${a.tool}${raw ? `: ${raw.split("\n")[0]}` : ""}`, { prose: true }).text.slice(0, SUMMARY_MAX);
}

/**
 * `approval.manager`: the manager `managerId` (the caller's own, from its env) allows or denies one pending approval of one of
 * its workers, once. Never "always". Refuses unless the owner turned `managerApprovals` on and every check below passes.
 */
export async function managerAnswer(args: unknown, d: ManagerAnswerDeps): Promise<Approval> {
  const a = isRecord(args) ? args : {};
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  const [managerId, approvalId, decision] = [str("managerId"), str("approvalId"), a.decision];
  if (!managerId || !approvalId) throw new CliError("managerId and approvalId are required");
  if (decision !== "allow" && decision !== "deny") throw new CliError('decision must be "allow" or "deny"');
  const problem = reasonProblem(a.reason);
  if (problem) throw new CliError(`${problem}. Nothing was answered.`);
  const risk = (a.risk ?? "high") as Risk;
  if (!RISKS.includes(risk)) throw new CliError(`risk must be one of: ${RISKS.join(", ")}`);
  const reason = String(a.reason).trim().slice(0, REASON_MAX);

  const mode = managersSettings(await d.loadConfig()).settings.managerApprovals;
  if (mode === "off") refuse("Only the owner answers approvals: managerApprovals is off. Ask them (or turn it on in Settings > Managers).");
  const cwd = d.cwdOf(managerId);
  if (cwd === undefined) throw new CliError(`manager ${managerId} not found; only a manager the host runs may answer`, 1, "not_found");
  const approval = d.approvals.get(approvalId);
  if (!approval) throw new CliError(`approval ${approvalId} not found`, 1, "not_found");
  if (approval.managerId !== managerId) refuse("This approval belongs to another manager's session; only its manager or the owner answers it.");
  if (approval.agentId === undefined) refuse("This is your own prompt, not a worker's: the owner answers it.");
  if (approval.kind !== "tool") refuse(`A ${approval.kind} is for the owner to answer.`);
  if (approval.status !== "pending") refuse(`already answered by ${approval.by}`);

  const now = (d.now ?? (() => new Date()))();
  const snap = d.loadSnapshot();
  // No snapshot = no PreToolUse hook, so nothing keeps a worker from running this command itself: refuse rather than guess.
  if (!snap) refuse("No permission policy is installed, so a worker cannot be told apart from you. Ask the owner.");
  const found = assess(approval, cwd);
  const derived = found.risk;
  const effective = worse(derived, risk);
  if (decision === "allow") {
    // Denying is always safe; allowing in sleep-only needs the owner to be asleep.
    if (mode === "sleep-only" && !asleepAt(snap!, now, [realOr(cwd, d.log)])) refuse("managerApprovals is sleep-only and the owner is not asleep: ask the owner.");
    const rule = blocked(approval, snap!, cwd, managerId);
    if (rule) refuse(`The owner's protection blocks this (${rule}); it can't be approved by a manager.`);
    if (mode === "low" && effective !== "low") refuse(`managerApprovals is low and this looks ${effective}-risk: the owner answers it.`);
  }
  // Logged before the answer: an answer nobody can see in the log never happens.
  (d.record ?? appendDecision)({
    project: cwd, managerId, worker: approval.agentId!, summary: summaryOf(approval), decision: decision === "allow" ? "granted" : "declined", reason,
    riskCheck: { reversible: effective === "low", outsideProject: found.outsideProject, touchesSecrets: found.touchesSecrets, risk: effective, note: `approval ${approval.id}, ${mode}; derivedRisk=${derived}, managerRisk=${risk}` },
  }, now);
  return d.approvals.answer(approvalId, `${ANSWER_BY}${managerId}`.slice(0, 64), decision, decision === "deny" ? { message: `Your manager denied this request: ${reason}` } : {}, now);
}
