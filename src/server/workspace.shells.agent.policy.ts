import { maskText } from "../claude/secret.mask.ts";
import { appendAudit } from "../commands/hook.audit.ts";
import { BASELINE_SNAPSHOT, loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { safeRealpath } from "../host/fs.safe.ts";
import { HostCallError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { projectRootOf } from "../host/pins.ts";
import { auditDetail, readLogDetail } from "../policy/audit.detail.ts";
import { outOfBandResult } from "../policy/browser.outofband.ts";
import { desktopOutOfBandResult } from "../policy/desktop.outofband.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import type { HookInput, PolicySnapshot } from "../policy/policy.types.ts";
import { fail } from "./workspace.http.ts";

// The checks in front of every call of the MCP terminal tools (`?as=<manager id>` marks such a call): who the manager is, that it keeps
// to its own project, whether a command is allowed (the PreToolUse evaluator, as for the Bash tool) and the audit line.

/** Who a manager is, as the host knows it. */
export interface AgentIdentity { cwd: string; callName?: string }
export interface AgentDeps {
  /** The manager's record, or null when the host does not know it; throws when the host can't be asked. */
  lookup: (managerId: string) => Promise<AgentIdentity | null>;
  /** The policy snapshot (null = none loaded: terminal runs are checked against `BASELINE_SNAPSHOT`, protection off). */
  snapshot: () => PolicySnapshot | null;
  /** How long a run call waits for its command before answering "still running" (default `RUN_WAIT_MS`; tests shorten it). */
  waitMs?: number;
}
export interface Who { id: string; name: string }

export const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, unavailable: 503 } as const;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const AUDIT_TEXT_MAX = 80;
const ID_SHOWN = 8;

export const defaultAgentDeps: AgentDeps = {
  async lookup(managerId) {
    try {
      return (await hostCall<{ manager: AgentIdentity }>({ verb: "status", args: { managerId } } as HostCall)).manager;
    } catch (err) {
      if (err instanceof HostCallError && err.status === 404) return null;
      throw err;
    }
  },
  snapshot: loadSnapshot,
};

/** The folder with symlinks resolved (a project may be reached by either name); a folder that is gone stays as given, and can't match a live project anyway. */
const real = async (p: string): Promise<string> => {
  const r = await safeRealpath(p);
  return r.ok ? r.value : p;
};
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Why the policy refuses `command` as one complete Bash command of this manager's main session, or null. Deny and ask both refuse: an ask needs the owner. */
export function policyRefusal(command: string, root: string, managerId: string, snap: PolicySnapshot | null): string | null {
  const input: HookInput = { tool_name: "Bash", tool_input: { command }, cwd: root, session_id: managerId };
  const flagged = outOfBandResult(input);
  // No snapshot: the built-in baseline (protection off), as in the hook, so the always-on checks still gate a terminal run.
  const r = (flagged && !flagged.notice ? flagged : null) ?? desktopOutOfBandResult(input) ?? decideInProcess(input, snap ?? BASELINE_SNAPSHOT);
  if (r?.decision === "deny") return r.reason;
  if (r?.decision === "ask") return `${r.reason}. This needs the owner's yes, which a terminal tool does not ask for: leave it to the owner, or say so in your report.`;
  return null;
}

/** The manager behind `as`, checked with the host and kept to the project of `root`; or the refusal. */
export async function identify(deps: AgentDeps, root: string, as: string): Promise<{ ok: true; who: Who } | { ok: false; res: Response }> {
  if (!ID_RE.test(as)) return { ok: false, res: fail(HTTP.badRequest, "as: not a manager id") };
  let who: AgentIdentity | null;
  try {
    who = await deps.lookup(as);
  } catch (err) {
    return { ok: false, res: fail(HTTP.unavailable, `could not check manager ${as.slice(0, ID_SHOWN)} with the host (${msg(err)}); nothing was done`) };
  }
  if (!who) return { ok: false, res: fail(HTTP.notFound, `manager ${as.slice(0, ID_SHOWN)} is not known to the host`) };
  const name = who.callName?.trim() || `manager ${as.slice(0, ID_SHOWN)}`;
  if ((await real(projectRootOf(who.cwd))) !== (await real(projectRootOf(root)))) return { ok: false, res: fail(HTTP.forbidden, `${name} works in another project; its terminals are not yours to use`) };
  return { ok: true, who: { id: as, name } };
}

/** One audit line: the manager, the call, the terminal and the first 80 characters (secrets masked, at the owner's log level; "off" keeps no detail). */
export function audit(who: Who, root: string, call: string, decision: "allow" | "deny" | "error", target: string, text?: string): void {
  // Shaped as a Bash call so `auditDetail` keeps the command at the owner's log level.
  const input: HookInput = { tool_name: "Bash", tool_input: { command: maskText((text ?? "").slice(0, AUDIT_TEXT_MAX)).text }, cwd: root, session_id: who.id };
  const detail = auditDetail(input, "manager", readLogDetail(), { CLAUDE_PROJECT_DIR: root });
  const failure = appendAudit({
    ts: new Date().toISOString(), session_id: who.id, agent_id: null, role: "manager", tool: "claude-manager", cap: null, decision, rule: `manager-change:${call}`, mode: null,
    ...(detail ? { detail: { ...detail, tool: call, manager: who.id, target } } : {}),
  });
  if (failure) process.stderr.write(`claude-manager: ${failure}\n`);
}
