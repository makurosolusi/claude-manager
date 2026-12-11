import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { awayDecision, toCliResult, type ApprovalKind } from "./approvals.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { RegistryDeps } from "./manager.types.ts";

// A child's stdio `can_use_tool` request → an Approval (PLAN/10 §6.2), and the answer back to the child once it settles.

export const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Files the approval (a prompt while asleep is answered at once, without asking, protection on or off),
 * broadcasts it, and answers the child when it is resolved. `changed` runs after each step that can move the status.
 */
export function bridgePermission(o: {
  rec: ManagerRecord; child: ChatProcess; req: PermissionRequest; now: Date; changed: () => void; log: (line: string) => void;
  d: Pick<RegistryDeps, "approvals" | "loadSnapshot" | "onEvent">;
}): void {
  const { rec, req, now, d } = o;
  const a = d.approvals.createApproval({
    managerId: rec.id, requestId: req.requestId, tool: req.toolName, input: req.input, kind: kindOf(req.toolName),
    ...(req.agentId ? { agentId: req.agentId } : {}), suggestions: req.suggestions,
  }, now);
  // A worker's prompt while asleep waits for its manager when the owner let managers answer (`managerApprovals`); else it is denied at once.
  const managerMayAnswer = !!a.agentId && a.kind === "tool" && managersSettings(loadConfigSync()).settings.managerApprovals !== "off";
  const away = managerMayAnswer ? null : awayDecision(a, d.loadSnapshot(), rec.cwd, now, o.log);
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
