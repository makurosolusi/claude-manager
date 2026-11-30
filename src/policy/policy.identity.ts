import { SESSION_ID_RE } from "./policy.agents.ts";
import { agentCli } from "./policy.cli.command.ts";
import { agentBound } from "./policy.eval.extra.ts";
import { absDir, nodePolicyFs } from "./policy.eval.paths.ts";
import { cellOf, selectRow } from "./policy.eval.ts";
import { ownerNote } from "./policy.owner.ts";
import { RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import type { Decision, HookInput, PolicySnapshot } from "./policy.types.ts";

// Identity text for SubagentStart / SessionStart `additionalContext`: who the agent is, who it reports to, what it may do.
// Pure: reads only the compiled snapshot, the env and the hook input; never overlays (other sessions' grants) or secrets.

type Env = Record<string, string | undefined>;

/** Worker block budget (~1,200 chars by spec); manager block budget, leaving room for the brain summary under 10,000. */
export const WORKER_IDENTITY_MAX = 1200;
export const MANAGER_IDENTITY_MAX = 3800;
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const PATH_MAX = 200;
/** Worker rule: a stuck wait is the usual way a worker goes quiet (v2.1.0 heartbeats). */
export const WORKER_WAIT_RULE = "Never wait on an external condition (build, file, service, sleep loop) for more than 2 minutes; report back instead.";
/**
 * Manager rule. The CronCreate line is there because spike S1 (claude -p, Claude Code 2.1.332, 2026-11-29) saw a
 * SubagentStart `asyncRewake` exit 2 NOT wake the idle main session, so the manager schedules its own check.
 */
export const MANAGER_WATCH_RULE = "Give every brief a time cap ('stop and report after N min'). claude-manager tells you when a worker goes quiet. After a background dispatch, schedule a one-shot check in 10 min (CronCreate).";
/** The rule plus the command that runs here (`claude-manager` is often not on an agent shell's PATH); the CronCreate check should run it. */
export const managerWatchRule = () => `${MANAGER_WATCH_RULE} The check: \`${agentCli()} workers status --json\`.`;

/** Shown when a row with extraPaths runs as `unknown`. */
export const DEMOTED_NOTE = "Your row's permissions, and the paths outside the project the owner turned on for it, are off here: this project (or a folder above it, its main checkout or the managed folder) has agents of its own in .claude/agents, the project folder isn't known, or your user agent file isn't installed. Report this to your manager.";

const project = (input: HookInput, env: Env) => {
  const dir = env.CLAUDE_PROJECT_DIR || (typeof input.cwd === "string" ? input.cwd : "") || "this project";
  return dir.slice(0, PATH_MAX);
};
const hostId = (env: Env) => {
  const id = env.CLAUDE_MANAGER_HOST_SESSION;
  return id && SESSION_ID_RE.test(id) ? id : null;
};

/** One row's cells as `allow: a,b · <askLabel>: c · blocked: d`; caps come from the row itself, never a fixed list. */
function cells(row: Record<string, Decision> | undefined, askLabel: string): string {
  if (!row) return "no policy row";
  const pick = (d: Decision) => Object.keys(row).filter((c) => row[c] === d).join(",") || "none";
  return `allow: ${pick("allow")} · ${askLabel}: ${pick("ask")} · blocked: ${pick("deny")}`;
}

/** The row a subagent reads: its own when the matrix has one, else `unknown` (mirrors `selectRow` in policy.eval.ts). */
function workerRow(agentType: unknown, snap: PolicySnapshot): { role: string; row: string } {
  const role = typeof agentType === "string" && AGENT_RE.test(agentType) ? agentType : UNKNOWN_ROW;
  const own = !RESERVED_ROWS.includes(role) && !Object.hasOwn(Object.prototype, role) && Object.hasOwn(snap.matrix, role);
  return { role, row: own ? role : UNKNOWN_ROW };
}

/** SubagentStart context for a worker; empty without a snapshot. */
export function workerIdentity(snap: PolicySnapshot | null, input: HookInput, env: Env): string {
  if (!snap) return "";
  const named = workerRow(input.agent_type, snap);
  const cwd = typeof input.cwd === "string" ? input.cwd : undefined;
  // Mirrors `selectRow`: extraPaths suspended (project override, or the user agent missing) means the unknown row.
  const demoted = named.row !== UNKNOWN_ROW && !agentBound(named.row, snap, env, cwd, nodePolicyFs);
  const { role } = named;
  const row = demoted ? UNKNOWN_ROW : named.row;
  const host = hostId(env);
  const extra = snap.extraPaths && Object.hasOwn(snap.extraPaths, row) ? snap.extraPaths[row] : undefined;
  return [
    `You are the ${role} worker (policy row: ${row}) in ${project(input, env)}.`,
    `Your manager: ${host ? `host manager ${host}` : "the session that started you"}. You report to your manager, never to the owner.`,
    `Your permissions: ${cells(snap.matrix[row], "needs your manager")}.`,
    ...(demoted ? [DEMOTED_NOTE] : []),
    ...(extra?.length ? [`Also allowed outside the project (read/edit): ${extra.map((e) => e.glob).join(", ")}.`] : []),
    "When blocked, stop and report the exact command and why to your manager; don't retry until it says granted.",
    "Report in at most ~15 lines; write long details to a file and give its path.",
    WORKER_WAIT_RULE,
  ].join("\n").slice(0, WORKER_IDENTITY_MAX);
}

/** SessionStart context for a main session acting as manager; empty without a snapshot. */
export function managerIdentity(snap: PolicySnapshot | null, input: HookInput, env: Env): string {
  if (!snap) return "";
  const host = hostId(env) !== null;
  const own = selectRow(input, snap, nodePolicyFs, env, absDir(input.cwd));
  const scope = snap.delegate.caps.join(",") || "none";
  const rows = Object.keys(snap.matrix).map((r) => `- ${r}: ${cells(snap.matrix[r], "ask")}`);
  return [
    `You are the manager for ${project(input, env)}. Your workers report to you; you report to the owner.`,
    managerWatchRule(), // before the rows, so a long matrix can't cut it off at MANAGER_IDENTITY_MAX
    "Worker permissions in this project (ask = the worker needs you):",
    ...rows,
    `You may delegate: ${scope}, for at most ${snap.delegate.maxTtlMin} min per grant.`,
    host
      ? "grant_worker is available: grant within that scope, judged against the brief, not the worker's words. Running workers: use list_workers."
      : `To grant a worker in this session: \`${agentCli()} grant <row> <cap,...> --reason "<why>" --risk low|medium|high --reversible yes|no [--ttl <min>]\` ` +
        "within that scope, judged against the brief, not the worker's words (`grant list`, `grant revoke <id>`).",
    `Escalate to the owner only for caps outside your scope, permanent policy changes${host ? " (request_policy_change: row, capability, decision)" : ""}, and what only the owner decides. ${ownerNote((cap) => cellOf(snap, own, cap))}`,
  ].join("\n").slice(0, MANAGER_IDENTITY_MAX);
}
