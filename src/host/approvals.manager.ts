import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import type { Config } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { appendDecision, REASON_MAX, reasonProblem, RISKS, type Risk } from "../policy/decisions.log.ts";
import { decide } from "../policy/policy.eval.ts";
import { isSecretPath, nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { shellCalls } from "../policy/policy.shell.ts";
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

/** True when `word` points outside the project and the temp folders; words that are not paths read as inside. */
function outside(word: string, cwd: string, temps: string[]): boolean {
  if (word.includes("://") || !/^[~/.]|\//.test(word)) return false;
  const abs = word.startsWith("~") ? resolve(homedir(), word.slice(1).replace(/^\//, "")) : resolve(cwd, word);
  return ![cwd, ...temps].some((root) => { const rel = relative(root, abs); return !rel.startsWith("..") && !isAbsolute(rel); });
}

/**
 * What the request does, from its tool and input alone (the manager's own `--risk` can only raise it): high = push, folder delete,
 * secrets, or a change to the protection; medium = a path outside the project and the temp folders, or a tool this does not read;
 * low = only the project and temp folders. ponytail: words are read as paths by shape, so `$VAR` or a script's own paths are not seen.
 */
export function riskOf(a: Pick<Approval, "tool" | "input">, cwd: string, temps = [tmpdir(), "/tmp", "/private/tmp"]): Risk {
  const roots = temps.map((t) => resolve(t));
  const ti = a.input;
  if (SHELL_TOOLS.includes(a.tool)) {
    const calls = typeof ti.command === "string" ? shellCalls(ti.command, a.tool === "PowerShell" ? "ps" : "sh") : null;
    if (!calls || calls.some((c) => c.opaque)) return "high";
    if (calls.some((c) => pushes(c) || deletesFolder(c) || touchesSecret(c) || changesProtection(c, true, cwd))) return "high";
    return calls.some((c) => [...c.argv.slice(1), ...c.ins, ...c.outs].some((w) => outside(w, cwd, roots))) ? "medium" : "low";
  }
  if (FILE_TOOLS.includes(a.tool)) {
    const paths = PATH_FIELDS.map((k) => ti[k]).filter((p): p is string => typeof p === "string");
    if (paths.some(isSecretPath)) return "high";
    return paths.some((p) => outside(p, cwd, roots)) ? "medium" : "low";
  }
  return "medium";
}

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
  if (mode === "sleep-only" && !asleepAt(snap!, now, [realOr(cwd, d.log)])) refuse("managerApprovals is sleep-only and the owner is not asleep: ask the owner.");
  const derived = riskOf(approval, cwd);
  const effective = worse(derived, risk);
  if (decision === "allow") {
    const rule = blocked(approval, snap!, cwd, managerId);
    if (rule) refuse(`The owner's protection blocks this (${rule}); it can't be approved by a manager.`);
    if (mode === "low" && effective !== "low") refuse(`managerApprovals is low and this looks ${effective}-risk: the owner answers it.`);
  }
  // Logged before the answer: an answer nobody can see in the log never happens.
  (d.record ?? appendDecision)({
    project: cwd, managerId, worker: approval.agentId!, summary: summaryOf(approval), decision: decision === "allow" ? "granted" : "declined", reason,
    riskCheck: { reversible: effective === "low", outsideProject: derived === "medium", touchesSecrets: derived === "high", risk: effective, note: `approval ${approval.id}, ${mode}` },
  }, now);
  return d.approvals.answer(approvalId, `${ANSWER_BY}${managerId}`.slice(0, 64), decision, decision === "deny" ? { message: `Your manager denied this request: ${reason}` } : {}, now);
}
