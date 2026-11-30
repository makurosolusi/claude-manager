import { SESSION_ID_RE } from "./policy.agents.ts";
import { agentCli } from "./policy.cli.command.ts";
import type { HookInput, PolicySnapshot } from "./policy.types.ts";

// Start text (SessionStart / SubagentStart `additionalContext`): who the agent is, who it reports to, what asks the owner.

type Env = Record<string, string | undefined>;

/** The main session's and a worker's block budgets: every session pays for them. */
export const MANAGER_IDENTITY_MAX = 600;
export const WORKER_IDENTITY_MAX = 300;
const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const ASKS = "push/release, recursive delete, secret files and changing this protection";

const isHosted = (env: Env) => !!env.CLAUDE_MANAGER_HOST_SESSION && SESSION_ID_RE.test(env.CLAUDE_MANAGER_HOST_SESSION);

/** SubagentStart context for a worker. */
export function workerIdentity(snap: PolicySnapshot | null, input: HookInput): string {
  const name = typeof input.agent_type === "string" && AGENT_RE.test(input.agent_type) ? input.agent_type.slice(0, 40) : "";
  const guard = { off: "", ask: " Push, recursive delete and secrets ask the owner.", manager: " Push, recursive delete and secrets need your manager's grant: if denied, stop and report the command." }[snap?.protect ?? "off"];
  return `You are a${name ? ` ${name}` : ""} worker; the session that started you is your manager. Report to it (max 15 lines), not to the owner.${guard} Never wait on a build, file or service for more than 2 minutes; report back.`
    .slice(0, WORKER_IDENTITY_MAX);
}

/** SessionStart context for every main session. */
export function managerIdentity(snap: PolicySnapshot | null, env: Env): string {
  const cli = agentCli();
  const grant = isHosted(env) ? "grant_worker" : `${cli} grant <agent> <cap> --reason "<why>" --risk low|medium|high --reversible yes|no`;
  const guard = {
    off: "",
    ask: ` These ask the owner: ${ASKS}.`,
    manager: ` These ask the owner: ${ASKS}. A worker's goes to you: allow it with \`${grant}\`. Granting within your delegation is your job, not a bypass.`,
  }[snap?.protect ?? "off"];
  return `You are the manager of the workers (subagents) you start: give each a time cap; they report to you, you report to the owner.${guard} To look at and manage them: \`${cli} workers status --json\`. Run \`${cli} guide\` before using any claude-manager command.`
    .slice(0, MANAGER_IDENTITY_MAX);
}
