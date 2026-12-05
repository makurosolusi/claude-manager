import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../cli.error.ts";
import { appendAudit } from "../commands/hook.audit.ts";
import { HOST_AGENT_ENV } from "../host/host.owned.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";

// Who runs a control command, from this process's own env only (no flag picks it), and the audit line of a manager's change.

/** `by` is what the host and the audit record: "manager:<id>" for an agent session, "cli" for the owner's terminal. */
export interface Caller {
  agent: boolean; id: string | null; by: string;
  /** The agent a host manager runs as (`frontend-manager`), from its env; recorded on its audit lines. */
  managerAgent?: string;
  /** Set by a refused change: what only a yes in a terminal allows. `confirmed` = that same text, once the owner said yes. */
  needs?: string; confirmed?: string;
}

/** Asks in the terminal; null when nobody is there to answer. */
export type Ask = ((q: string) => boolean) | null;
export const terminalAsk = (): Ask =>
  process.stdin.isTTY && process.stdout.isTTY ? (q) => /^y(es)?$/i.test((prompt(q) ?? "").trim()) : null;

/**
 * Runs `fn`; a change that needs the owner's yes is asked about and run again with exactly that confirmed. An agent is
 * never asked. `callerOf` reads the env, which a command can clear (`env -u CLAUDECODE ...`), so a flag alone never loosens.
 */
export async function withOwnerYes<T>(caller: Caller, ask: Ask | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const asker = ask === undefined ? terminalAsk() : ask;
    if (!caller.needs || caller.agent || !asker) throw err;
    if (!asker(`This allows: ${caller.needs}. Do it? [y/N]`)) throw new CliError("Cancelled, nothing changed.");
    caller.confirmed = caller.needs;
    return fn();
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The host manager, else the Claude Code session running the shell, else the owner's terminal. */
export function callerOf(env: NodeJS.ProcessEnv = process.env): Caller {
  const raw = env.CLAUDE_MANAGER_HOST_SESSION || env.CLAUDE_CODE_SESSION_ID;
  if (!raw && !env.CLAUDECODE) return { agent: false, id: null, by: "cli" };
  const id = raw && ID_RE.test(raw) ? raw : null;
  const managerAgent = env[HOST_AGENT_ENV];
  return { agent: true, id, by: `manager:${id ?? "unknown"}`.slice(0, 64), ...(managerAgent && ID_RE.test(managerAgent) ? { managerAgent } : {}) };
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
    ...(caller.managerAgent ? { detail: { agent: caller.managerAgent, ...(caller.id ? { manager: caller.id } : {}) } } : {}),
  });
}
