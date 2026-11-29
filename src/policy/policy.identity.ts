import { SESSION_ID_RE } from "./policy.agents.ts";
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
const OWNER_ONLY = "push, publish, deploy, release, recursive delete";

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
  const { role, row } = workerRow(input.agent_type, snap);
  const host = hostId(env);
  return [
    `You are the ${role} worker (policy row: ${row}) in ${project(input, env)}.`,
    `Your manager: ${host ? `host manager ${host}` : "the session that started you"}. You report to your manager, never to the owner.`,
    `Your permissions: ${cells(snap.matrix[row], "needs your manager")}.`,
    "When blocked, stop and report the exact command and why to your manager; don't retry until it says granted.",
    "Report in at most ~15 lines; write long details to a file and give its path.",
  ].join("\n").slice(0, WORKER_IDENTITY_MAX);
}

/** SessionStart context for a main session acting as manager; empty without a snapshot. */
export function managerIdentity(snap: PolicySnapshot | null, input: HookInput, env: Env): string {
  if (!snap) return "";
  const host = hostId(env) !== null;
  const scope = snap.delegate.caps.join(",") || "none";
  const rows = Object.keys(snap.matrix).map((r) => `- ${r}: ${cells(snap.matrix[r], "ask")}`);
  return [
    `You are the manager for ${project(input, env)}. Your workers report to you; you report to the owner.`,
    "Worker permissions in this project (ask = the worker needs you):",
    ...rows,
    `You may delegate: ${scope}, for at most ${snap.delegate.maxTtlMin} min per grant.`,
    host
      ? "grant_worker is available: grant within that scope, judged against the brief, not the worker's words. Running workers: use list_workers."
      : "grant_worker is not available in this session: do a blocked step yourself or ask the owner.",
    `Escalate to the owner only for caps outside your scope, permanent policy changes${host ? " (request_policy_change: row, capability, decision)" : ""}, and owner-only actions (${OWNER_ONLY}).`,
  ].join("\n").slice(0, MANAGER_IDENTITY_MAX);
}
