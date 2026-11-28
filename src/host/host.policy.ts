import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { coalesce, newRequest, staleChanges, validateRequest } from "../policy/policy.request.ts";
import { readRequests, writeRequests } from "../policy/policy.requests.store.ts";
import { setCell } from "../policy/policy.service.ts";
import type { PolicyChange, PolicyRequest } from "../policy/policy.types.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostArgs, HostEvent } from "./host.types.ts";
import type { NotifyKind } from "./notify.ts";

// Policy change requests on the host (PLAN/10 §8). The host is the only writer of policy-requests.json.

export const FILED_MESSAGE = "Filed for the owner. Don't retry the blocked step until you get the approval message; continue other work.";
export const STALE_PREFIX = "policy changed since the request";
const NOTE_MAX = 500;

export interface PolicyDeps {
  loadConfig: () => Promise<Config>;
  /** One user turn to the filing manager. */
  send: (managerId: string, text: string) => Promise<void>;
  /** Fan-out to subscribers (`inbox`, `resolved`). */
  onEvent: (e: HostEvent) => void;
  notify: (kind: NotifyKind, managerId: string) => void;
  /** Defaults to `applyPolicy` (config lock, floors, backup, rollback). */
  apply?: (build: (c: Config) => Config) => Promise<unknown>;
  audit?: (line: ApprovalAuditLine) => string | null;
  now?: () => Date;
  log?: (line: string) => void;
}

type PolicyVerbs = Pick<HostHandlers, "policy.request" | "policy.requests.list" | "policy.answer">;

const cells = (changes: PolicyChange[]) => changes.map((c) => `${c.row}.${c.capability} = ${c.decision}`).join(", ");
const bad = (msg: string): never => {
  throw new CliError(msg);
};
const conflict = (msg: string): never => {
  throw new CliError(msg, 1, "conflict");
};

/** The turn the filing manager gets once the owner answered. */
export function answerMessage(decision: "approve" | "deny", changes: PolicyChange[], note?: string): string {
  return decision === "approve"
    ? `[claude-manager] Owner approved: ${cells(changes)}. Retry the blocked step.`
    : `[claude-manager] Owner denied ${cells(changes)}${note ? ` (${note})` : ""}; do not retry, choose another way.`;
}

/** `policy.request`, `policy.requests.list`, `policy.answer`. Every read-modify-write of the file runs in one serial queue. */
export function policyHandlers(d: PolicyDeps): PolicyVerbs {
  const now = d.now ?? (() => new Date());
  const log = d.log ?? ((l: string) => console.error(l));
  const apply = d.apply ?? ((build) => applyPolicy(build));
  const audit = d.audit ?? ((line) => appendApprovalAudit(line));
  // ponytail: one in-memory queue for the whole file; the host is its only writer, so no file lock is needed.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = queue.then(fn);
    queue = run.catch(() => undefined); // the caller gets the error; the queue only orders
    return run;
  };
  const pendingCount = (reqs: PolicyRequest[]) => reqs.filter((r) => r.status === "pending").length;

  async function file(args: HostArgs<"policy.request">) {
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (!reason) bad("reason must be a non-empty string.");
    const v = validateRequest(await d.loadConfig(), args.changes);
    if (!v.ok) return bad(v.toolError);
    if ("alreadySet" in v) return { status: "answered" as const, message: v.message };
    const managerId = typeof args.managerId === "string" && args.managerId ? args.managerId : undefined;
    return serial(() => {
      const at = now();
      const r = coalesce(readRequests(), newRequest({ changes: v.changes, reason, managerId, blocked: args.blocked }, at));
      if (!r.ok) return bad(r.toolError);
      const kept = writeRequests(r.requests, at);
      d.onEvent({ type: "inbox", count: pendingCount(kept) });
      if (!r.merged) d.notify("policy_request", managerId ?? "");
      return { status: "filed" as const, id: r.request.id, message: FILED_MESSAGE };
    });
  }

  async function answer(args: HostArgs<"policy.answer">) {
    const { id, decision, by } = args;
    if (typeof id !== "string" || !id) bad("id must be a policy request id.");
    if (decision !== "approve" && decision !== "deny") bad('decision must be "approve" or "deny".');
    if (typeof by !== "string" || !by) bad("by must name who answered.");
    const note = typeof args.note === "string" && args.note.trim() ? args.note.trim().slice(0, NOTE_MAX) : undefined;
    return serial(async () => {
      const req = readRequests().find((r) => r.id === id); // re-read: the first answer has been written by now
      if (!req) throw new CliError(`policy request ${id} not found`, 1, "not_found");
      if (req.status !== "pending") conflict(`policy request ${id} is already ${req.status}`);
      if (decision === "approve") {
        await apply((config) => {
          const v = validateRequest(config, req.changes.map(({ row, capability, decision: dec }) => ({ row, capability, decision: dec })));
          const stale = staleChanges(config, req);
          if (stale.length) conflict(`${STALE_PREFIX}: ${stale.map((c) => `${c.row}.${c.capability}`).join(", ")}. Review it again.`);
          if (!v.ok) conflict(`policy request ${id} can't be applied: ${v.toolError}`);
          return req.changes.reduce((c, ch) => setCell(c, ch.row, ch.capability, ch.decision), config);
        });
      }
      const at = now();
      const status = decision === "approve" ? ("approved" as const) : ("denied" as const);
      const done: PolicyRequest = { ...req, status, answeredAt: at.toISOString(), answer: decision, ...(note ? { message: note } : {}) };
      // Re-read again: a filing may have coalesced into another request while the apply ran.
      writeRequests(readRequests().map((r) => (r.id === id ? done : r)), at);
      const failure = audit({
        ts: done.answeredAt!, approval_id: id, manager_id: req.managerId ?? "-", tool: "policy", kind: "policy", decision, by,
        latency_ms: Math.max(0, at.getTime() - Date.parse(req.createdAt)), change: `${req.changes[0]!.row}.${req.changes[0]!.capability}=${req.changes[0]!.decision}`,
      });
      if (failure) log(`policy request ${id}: ${failure}`);
      d.onEvent({ type: "resolved", managerId: req.managerId ?? "", approvalId: id, decision, by, kind: "policy" });
      if (req.managerId) {
        await d.send(req.managerId, answerMessage(decision, req.changes, note)).catch((err: unknown) =>
          log(`policy request ${id}: telling manager ${req.managerId} the answer failed: ${(err as Error).message}`));
      }
      return { status, request: done };
    });
  }

  return {
    "policy.request": file,
    "policy.requests.list": () => ({ requests: readRequests() }),
    "policy.answer": answer,
  };
}
