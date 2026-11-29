import { awayDecision, toCliResult, type ApprovalDecision, type ApprovalKind } from "./approvals.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { RegistryDeps } from "./manager.types.ts";

// A child's stdio `can_use_tool` request → an Approval (PLAN/10 §6.2), and the answer back to the child once it settles.

export const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `by` of a worker's prompt the host denied itself (audited like any answer). */
export const BY_HOST = "host";
export const WORKER_QUESTION_DENY = "claude-manager: workers don't ask the owner. Don't ask here: put it in your report to the manager.";

/**
 * The host's own answer to a worker's prompt, or null to file it for the owner. A question or plan is denied (the worker
 * reports it to its manager); a tool prompt always goes to the owner's approvals. Shared by chat and terminal mode.
 */
export function workerDecision(tool: string): ApprovalDecision | null {
  return kindOf(tool) === "tool" ? null : { decision: "deny", by: BY_HOST, message: WORKER_QUESTION_DENY };
}

/**
 * Files the approval (a worker's question or plan, or any prompt while asleep, is answered at once, without asking),
 * broadcasts it, and answers the child when it is resolved. `changed` runs after each step that can move the status.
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
  const away = (req.agentId ? workerDecision(req.toolName) : null) ?? awayDecision(a, d.loadSnapshot(), rec.cwd, now);
  if (away) d.approvals.resolve(a.id, away, now);
  else {
    d.onEvent({ type: "approval", managerId: rec.id, approval: a });
    o.changed();
  }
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
