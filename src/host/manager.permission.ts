import { existsSync, readFileSync } from "node:fs";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { awayDecision, toCliResult, type ApprovalDecision, type ApprovalKind } from "./approvals.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess } from "./chat.process.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { RegistryDeps } from "./manager.types.ts";
import { WORKER_PROMPT_DENY } from "./worker.deny.ts";

// A child's stdio `can_use_tool` request → an Approval (PLAN/10 §6.2), and the answer back to the child once it settles.

export const kindOf = (tool: string): ApprovalKind => (tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "plan" : "tool");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `by` of a worker's prompt the host denied itself (audited like any answer). */
export const BY_HOST = "host";
export const WORKER_QUESTION_DENY = WORKER_PROMPT_DENY;

/** The compiled snapshot, or null when missing or unreadable (then workers still ask their manager). */
function readSnapshot(): PolicySnapshot | null {
  try {
    return existsSync(policySnapshotPath()) ? parseSnapshot(readFileSync(policySnapshotPath(), "utf8")) : null;
  } catch (err) {
    process.stderr.write(`claude-manager host: policy snapshot unreadable, workers ask their manager: ${msg(err)}\n`);
    return null;
  }
}

/**
 * The host's own answer to a worker's prompt, of any kind (tool, question, plan): an allow when the matrix already
 * allows that tool call (same `decide` as PreToolUse; the prompt only fired for a built-in check, e.g. writes under
 * ~/.claude), else a deny, so a worker never reaches the owner; it reports to its manager. Questions and plans carry
 * no tool input to judge: always denied. `agentType` picks the row (the PTY relay carries it; stdio chat requests don't,
 * so those are judged on the matrix's `unknown` row).
 * Shared by chat and terminal mode. Resolved at once: no approval event.
 * With `workersAskManager` off in the snapshot: null, so the prompt goes to the owner's approvals as in v1.
 */
export function workerDecision(
  req: { toolName: string; input: Record<string, unknown>; cwd?: string; agentType?: string }, snapshot: PolicySnapshot | null = readSnapshot(),
): ApprovalDecision | null {
  if (snapshot?.workersAskManager === false) return null;
  if (snapshot && kindOf(req.toolName) === "tool") {
    try {
      const r = decideInProcess({ agent_id: "host-worker", tool_name: req.toolName, tool_input: req.input, ...(req.cwd ? { cwd: req.cwd } : {}), ...(req.agentType ? { agent_type: req.agentType } : {}) }, snapshot,
        // The worker's project, not the host's own process.env (the host serves every project).
        { CLAUDE_PROJECT_DIR: req.cwd });
      if (r.decision === "allow") return { decision: "allow", by: BY_HOST };
    } catch (err) {
      process.stderr.write(`claude-manager host: policy check of a worker prompt failed, denied: ${msg(err)}\n`);
    }
  }
  return { decision: "deny", by: BY_HOST, message: WORKER_PROMPT_DENY };
}

/**
 * Files the approval (a worker's prompt, or any prompt while asleep, is answered at once, without asking),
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
  const snapshot = d.loadSnapshot();
  const away = (req.agentId ? workerDecision({ toolName: req.toolName, input: req.input, cwd: rec.cwd }, snapshot) : null) ?? awayDecision(a, snapshot, rec.cwd, now);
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
