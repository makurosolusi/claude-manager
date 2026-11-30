import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";

// Who runs a control command, from this process's own env only (no flag picks it), and the audit line of a manager's change.

/** `by` is what the host and the audit record: "manager:<id>" for an agent session, "cli" for the owner's terminal. */
export interface Caller { agent: boolean; id: string | null; by: string }

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The host manager, else the Claude Code session running the shell, else the owner's terminal. */
export function callerOf(env: NodeJS.ProcessEnv = process.env): Caller {
  const raw = env.CLAUDE_MANAGER_HOST_SESSION || env.CLAUDE_CODE_SESSION_ID;
  if (!raw && !env.CLAUDECODE) return { agent: false, id: null, by: "cli" };
  const id = raw && ID_RE.test(raw) ? raw : null;
  return { agent: true, id, by: `manager:${id ?? "unknown"}`.slice(0, 64) };
}

/** One line in the policy audit for a change an agent session made; an error text when it can't be written. */
export function auditChange(caller: Caller, what: string, ok: boolean, now = new Date()): string | null {
  if (!caller.agent) return null;
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  return appendAudit({
    ts: now.toISOString(), session_id: caller.id, agent_id: null, role: "manager", tool: "claude-manager", cap: null,
    decision: ok ? "allow" : "error", rule: `manager-change:${what}`, mode: null,
  });
}
