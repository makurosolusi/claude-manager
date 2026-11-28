import { awayDecision, toCliResult, type ApprovalKind } from "./approvals.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { RegistryDeps } from "./manager.types.ts";

// A child's stdio `can_use_tool` request → an Approval (PLAN/10 §6.2), and the answer back to the child once it settles.

const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `by` of a worker's prompt the host denied itself (audited like any answer). */
export const BY_HOST = "host";
export const WORKER_ASK_DENY =
  "claude-manager: workers don't ask the owner. Stop and report what you need to your manager; the manager can grant it with grant_worker.";
export const WORKER_QUESTION_DENY = "claude-manager: workers don't ask the owner. Don't ask here: put it in your report to the manager.";

/** A worker (the request carries its `agent_id`) never reaches the owner: its prompt is denied at once, pointing it at its manager. */
const workerDecision = (kind: ApprovalKind) =>
  ({ decision: "deny", by: BY_HOST, message: kind === "tool" ? WORKER_ASK_DENY : WORKER_QUESTION_DENY }) as const;

/**
 * Files the approval (a worker's, or any while asleep, is answered at once, without asking), broadcasts it, and answers
 * the child when it is resolved. `changed` runs after each step that can move the status (needs_you and back).
 */
export function bridgePermission(o: {
  rec: ManagerRecord; child: ChatProcess; req: PermissionRequest; now: Date; changed: () => void; log: (line: string) => void;
  d: Pick<RegistryDeps, "approvals" | "loadSnapshot" | "onEvent">;
}): void {
  const { rec, req, now, d } = o;
  const a = d.approvals.createApproval({
    managerId: rec.id, requestId: req.requestId, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
    ...(req.agentId ? { agentId: req.agentId } : {}),
  }, now);
  const away = req.agentId ? workerDecision(a.kind) : awayDecision(a, d.loadSnapshot(), rec.cwd, now);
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
