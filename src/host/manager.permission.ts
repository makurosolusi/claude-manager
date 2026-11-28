import { decide, nodePolicyFs } from "../policy/policy.eval.ts";
import { grantScope, NO_GRANT_ROWS } from "../policy/policy.grants.ts";
import type { Capability, PolicyEnv, PolicyFs, PolicySnapshot } from "../policy/policy.types.ts";
import { awayDecision, toCliResult, type ApprovalDecision, type ApprovalKind } from "./approvals.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { RegistryDeps } from "./manager.types.ts";

// A child's stdio `can_use_tool` request → an Approval (PLAN/10 §6.2), and the answer back to the child once it settles.

export const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const withAllow = (snap: PolicySnapshot, row: string, cap: Capability): PolicySnapshot =>
  ({ ...snap, matrix: { ...snap.matrix, [row]: { ...snap.matrix[row]!, [cap]: "allow" } } });

/** `by` of a worker's prompt the host denied itself (audited like any answer). */
export const BY_HOST = "host";
export const WORKER_ASK_DENY =
  "claude-manager: workers don't ask the owner. Stop and report what you need to your manager; the manager can grant it with grant_worker.";
export const WORKER_QUESTION_DENY = "claude-manager: workers don't ask the owner. Don't ask here: put it in your report to the manager.";

/** What the host knows about one worker prompt (chat `can_use_tool` or terminal relay). */
export interface WorkerPrompt {
  managerId: string;
  cwd: string;
  tool: string;
  input: Record<string, unknown>;
  agentId: string;
  /** The worker's agent type from the worker registry; unknown → the policy's `unknown` row. */
  agentType?: string;
  snapshot: PolicySnapshot | null;
  now: Date;
  log: (line: string) => void;
  fs?: PolicyFs;
  env?: PolicyEnv;
}

/**
 * Whether a manager grant could clear this tool prompt: the policy is on (a snapshot exists), `decide` on the request
 * says ask or deny on a plain worker cell whose capability is in the manager's delegated scope, and the same request
 * with that cell at allow is allowed.
 * Anything else (policy off, unmodelled tool, compound shell, floors, protected paths, a settings `ask` rule) a grant can't fix.
 * The host never sees the permission mode, so bypass-only `push` grants are not counted: such a prompt goes to the owner.
 */
function managerCanGrant(p: WorkerPrompt): boolean {
  if (!p.snapshot) return false;
  const input = {
    tool_name: p.tool, tool_input: p.input, cwd: p.cwd, agent_id: p.agentId, session_id: p.managerId,
    ...(p.agentType ? { agent_type: p.agentType } : {}),
  };
  const fs = p.fs ?? nodePolicyFs;
  const env = p.env ?? { HOME: process.env.HOME };
  try {
    const r = decide(input, p.snapshot, fs, env, p.now);
    if (!r.cap || NO_GRANT_ROWS.includes(r.row) || !Object.hasOwn(p.snapshot.matrix, r.row)) return false;
    // ask on the cell, or the escalation's deny of an ask/default cell; an owner's deny cell is never lifted.
    // Compound shell is not plain: a grant never lifts it (policy.eval.ts 5b), so it must reach the owner.
    const plain = (rule: string) => rule === `role:${r.row}.${r.cap}`;
    const liftable = r.decision === "ask" ? plain(r.rule) : r.decision === "deny" && r.rule.startsWith("escalated:") && plain(r.rule.slice(10));
    if (!liftable || !grantScope(p.snapshot.delegate, p.managerId, false).includes(r.cap)) return false;
    // A grant acts like an allow cell, and the later checks (project scope, protected paths, uncertain text) still run.
    return decide(input, withAllow(p.snapshot, r.row, r.cap), fs, env, p.now).decision === "allow";
  } catch (err) {
    p.log(`manager ${p.managerId}: policy check of worker ${p.agentId}'s ${p.tool} prompt failed, asking the owner: ${msg(err)}`);
    return false;
  }
}

/**
 * The host's own answer to a worker's prompt, or null to file it for the owner. A question or plan is always denied
 * (report it to the manager); a tool prompt only when a manager grant could clear it, else nothing would and the worker
 * would loop on the same deny without the owner ever seeing it. Shared by chat and terminal mode.
 */
export function workerDecision(p: WorkerPrompt): ApprovalDecision | null {
  const kind = kindOf(p.tool);
  if (kind !== "tool") return { decision: "deny", by: BY_HOST, message: WORKER_QUESTION_DENY };
  return managerCanGrant(p) ? { decision: "deny", by: BY_HOST, message: WORKER_ASK_DENY } : null;
}

/**
 * Files the approval (a worker's the manager can grant, or any while asleep, is answered at once, without asking),
 * broadcasts it, and answers the child when it is resolved. `changed` runs after each step that can move the status.
 * `agentType` looks a worker's type up by agent id (defaults to none: the policy's `unknown` row).
 */
export function bridgePermission(o: {
  rec: ManagerRecord; child: ChatProcess; req: PermissionRequest; now: Date; changed: () => void; log: (line: string) => void;
  d: Pick<RegistryDeps, "approvals" | "loadSnapshot" | "onEvent">; agentType?: (agentId: string) => string | undefined;
}): void {
  const { rec, req, now, d } = o;
  const a = d.approvals.createApproval({
    managerId: rec.id, requestId: req.requestId, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
    ...(req.agentId ? { agentId: req.agentId } : {}),
  }, now);
  const snapshot = d.loadSnapshot();
  const agentType = req.agentId ? o.agentType?.(req.agentId) : undefined;
  const worker = req.agentId
    ? workerDecision({ managerId: rec.id, cwd: rec.cwd, tool: req.toolName, input: req.input, agentId: req.agentId, snapshot, now, log: o.log, ...(agentType ? { agentType } : {}) })
    : null;
  const away = worker ?? awayDecision(a, snapshot, rec.cwd, now);
  if (away) d.approvals.resolve(a.id, away, now);
  else {
    d.onEvent({ type: "approval", managerId: rec.id, approval: a });
    o.changed();
  }
  if (!away) d.approvals.onPending(a, rec.cwd);
  void d.approvals.wait(a.id).then((done) => {
    try {
      o.child.answerPermission(done.requestId, toCliResult(done));
    } catch (err) {
      o.log(`manager ${rec.id}: answering approval ${done.id} failed: ${msg(err)}`);
    }
    d.onEvent({ type: "resolved", managerId: rec.id, approvalId: done.id, decision: done.resolution ?? done.status, by: done.by ?? "" });
    o.changed();
  });
}
