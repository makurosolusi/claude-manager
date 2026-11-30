import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { coalesce, newRequest, validateRequest } from "../policy/policy.request.ts";
import { staleChanges } from "../policy/policy.request.review.ts";
import { readRequests, writeRequests } from "../policy/policy.requests.store.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { type Overlay, OWNER_BY, updateOverlays } from "../policy/policy.overlays.ts";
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
/** "Allow for 24 h" window. */
export const TEMPORARY_MS = 24 * 3_600_000;
/** Filings by one manager closer together than this are one burst: one notification (the dashboard groups them the same way). */
export const NOTIFY_BURST_MS = 2 * 60_000;
/** Filers that are not a manager session (the owner's own requests, the watcher's escalations): no answer turn. */
const NOT_A_MANAGER = new Set(["owner", "watcher"]);

export interface PolicyDeps {
  loadConfig: () => Promise<Config>;
  /** One user turn to the filing manager. */
  send: (managerId: string, text: string) => Promise<void>;
  /** Fan-out to subscribers (`inbox`, `resolved`). */
  onEvent: (e: HostEvent) => void;
  notify: (kind: NotifyKind, managerId: string) => void;
  /** Defaults to `applyPolicy` (config lock, backup, rollback). */
  apply?: (build: (c: Config) => Config) => Promise<unknown>;
  audit?: (line: ApprovalAuditLine) => string | null;
  now?: () => Date;
  log?: (line: string) => void;
  /** Adds owner overlays ("Allow for 24 h"); defaults to the overlays file. */
  addOverlays?: (list: Overlay[], now: Date) => unknown;
}

type PolicyVerbs = Pick<HostHandlers, "policy.request" | "policy.requests.list" | "policy.answer">;

/** Presets without a row: a request on one is refused. */
const skippedRows = async () => skippedPresets(await loadManifest());
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const cells = (changes: PolicyChange[]) => changes.map((c) => `${c.row}.${c.capability} = ${c.decision}`).join(", ");
const bad = (msg: string): never => {
  throw new CliError(msg);
};
const conflict = (msg: string): never => {
  throw new CliError(msg, 1, "conflict");
};

/** The turn the filing manager gets once the owner answered; `until` (ISO) is the end of a temporary allow. */
export function answerMessage(decision: "approve" | "temporary" | "deny", changes: PolicyChange[], note?: string, until?: string): string {
  if (decision === "temporary") {
    return `[claude-manager] Owner allowed ${changes.map((c) => `${c.row}.${c.capability}`).join(", ")} for 24 h (until ${clockOf(until!)}). Retry the blocked step.`;
  }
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
  const addOverlays = d.addOverlays ?? ((list, at) => updateOverlays(nodePolicyFs, (old) => [...old, ...list], at));
  // ponytail: one in-memory queue for the whole file; the host is its only writer, so no file lock is needed.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T> | T): Promise<T> => {
    const run = queue.then(fn);
    queue = run.catch(() => undefined); // the caller gets the error; the queue only orders
    return run;
  };
  const lastFiled = new Map<string, number>(); // manager id → ms of its latest new filing
  const pendingCount = (reqs: PolicyRequest[]) => reqs.filter((r) => r.status === "pending").length;

  async function file(args: HostArgs<"policy.request">) {
    const reason = typeof args.reason === "string" ? args.reason.trim() : "";
    if (!reason) bad("reason must be a non-empty string.");
    const v = validateRequest(await d.loadConfig(), args.changes, await skippedRows());
    if (!v.ok) return bad(v.toolError);
    if ("alreadySet" in v) return { status: "answered" as const, message: v.message };
    const managerId = typeof args.managerId === "string" && args.managerId ? args.managerId : undefined;
    return serial(() => {
      const at = now();
      const r = coalesce(readRequests(), newRequest({ changes: v.changes, reason, managerId, blocked: args.blocked }, at));
      if (!r.ok) return bad(r.toolError);
      const kept = writeRequests(r.requests, at);
      d.onEvent({ type: "inbox", count: pendingCount(kept) });
      if (!r.merged) {
        const key = managerId ?? "";
        const last = lastFiled.get(key);
        lastFiled.set(key, at.getTime());
        if (last === undefined || at.getTime() - last >= NOTIFY_BURST_MS) d.notify("policy_request", key);
      }
      return { status: "filed" as const, id: r.request.id, message: FILED_MESSAGE };
    });
  }

  async function answer(args: HostArgs<"policy.answer">) {
    const { id, decision, by } = args;
    if (typeof id !== "string" || !id) bad("id must be a policy request id.");
    if (decision !== "approve" && decision !== "deny" && decision !== "temporary") bad('decision must be "approve", "temporary" or "deny".');
    if (typeof by !== "string" || !by) bad("by must name who answered.");
    const note = typeof args.note === "string" && args.note.trim() ? args.note.trim().slice(0, NOTE_MAX) : undefined;
    const out = await serial(async () => {
      const req = readRequests().find((r) => r.id === id); // re-read: the first answer has been written by now
      if (!req) throw new CliError(`policy request ${id} not found`, 1, "not_found");
      if (req.status !== "pending") conflict(`policy request ${id} is already ${req.status}`);
      const at = now();
      const until = new Date(at.getTime() + TEMPORARY_MS).toISOString();
      if (decision === "temporary" && !req.changes.every((c) => c.decision === "allow")) conflict(`policy request ${id} can't be allowed for 24 h: only allow changes can be temporary`);
      const skipped = await skippedRows();
      const check = (config: Config) => {
        const v = validateRequest(config, req.changes.map(({ row, capability, decision: dec }) => ({ row, capability, decision: dec })), skipped);
        const stale = staleChanges(config, req, skipped);
        if (stale.length) conflict(`${STALE_PREFIX}: ${stale.map((c) => `${c.row}.${c.capability}`).join(", ")}. Review it again.`);
        if (!v.ok) conflict(`policy request ${id} can't be applied: ${v.toolError}`);
      };
      // "Allow for 24 h" is one owner overlay per cell; the matrix itself stays as it is.
      if (decision === "temporary") {
        check(await d.loadConfig());
        await addOverlays(req.changes.map((c) => ({ id: crypto.randomUUID(), row: c.row, cap: c.capability, until, by: OWNER_BY, reason: `Request ${id}` })), at);
      }
      if (decision === "approve") await apply((config) => (check(config), req.changes.reduce((c, ch) => setCell(c, ch.row, ch.capability, ch.decision, skipped), config)));
      const status = decision === "deny" ? ("denied" as const) : ("approved" as const);
      const from = Object.fromEntries(req.changes.map((c) => [`${c.row}.${c.capability}`, c.before ?? "ask"]));
      const done: PolicyRequest = {
        ...req, status, answeredAt: at.toISOString(), answer: decision, ...(note ? { message: note } : {}),
        ...(decision === "temporary" ? { temporary: { until, from } } : {}),
      };
      // Re-read again: a filing may have coalesced into another request while the apply ran.
      writeRequests(readRequests().map((r) => (r.id === id ? done : r)), at);
      const failure = audit({
        ts: done.answeredAt!, approval_id: id, manager_id: req.managerId ?? "-", tool: "policy", kind: "policy", decision, by,
        latency_ms: Math.max(0, at.getTime() - Date.parse(req.createdAt)), change: `${req.changes[0]!.row}.${req.changes[0]!.capability}=${req.changes[0]!.decision}`,
      });
      if (failure) log(`policy request ${id}: ${failure}`);
      d.onEvent({ type: "resolved", managerId: req.managerId ?? "", approvalId: id, decision, by, kind: "policy" });
      return { status, request: done, turn: answerMessage(decision, req.changes, note, until) };
    });
    // Outside the queue and not awaited: a slow manager (spawn, writer lock) must not stall every other policy answer.
    const managerId = out.request.managerId;
    if (managerId && !NOT_A_MANAGER.has(managerId)) {
      void d.send(managerId, out.turn).catch((err: unknown) => log(`policy request ${id}: telling manager ${managerId} the answer failed: ${msg(err)}`));
    }
    return { status: out.status, request: out.request };
  }

  return {
    "policy.request": file,
    "policy.requests.list": () => ({ requests: readRequests() }),
    "policy.answer": answer,
  };
}
