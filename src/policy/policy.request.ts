import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { effectivePolicy, skippedRowError } from "./policy.effective.ts";
import { CAPABILITIES, DECISIONS, isCapability, isDecision } from "./policy.presets.ts";
import { cellValue, migratePolicy, setCell } from "./policy.service.ts";
import type { Capability, PolicyChange, PolicyRequest } from "./policy.types.ts";

// Policy change requests (spec PLAN/10 §8): pure logic. The host owns filing, the store and the answers.
// Staleness, the approval preview and the watcher live in `policy.request.review`.

export const REQUEST_CHANGES_MAX = 4;
export const REQUEST_REASON_MAX = 500;
/** Coalesced reasons kept per request (newest win). */
export const REQUEST_REASONS_MAX = 5;
export const REQUESTS_PENDING_MAX = 10;

export const NO_POLICY_ERROR = "no permission policy is active, so there is no cell to change. The owner has to set one up first; say so in your report.";

export type ValidateResult =
  | { ok: true; changes: PolicyChange[] }
  | { ok: true; alreadySet: true; message: string }
  | { ok: false; toolError: string; setupPolicy?: true };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (toolError: string) => ({ ok: false as const, toolError });

/**
 * Checks a `request_policy_change` input against the current policy, on a copy (nothing is written). Returns the changes
 * still needed, each with its current cell as `before`. Any cell can be requested; the owner decides. `alreadySet` when every cell already holds the value; else a
 * tool error for the manager model naming what was refused and what to do instead. `setupPolicy` = no enabled policy.
 */
export function validateRequest(stored: Config, changes: unknown, skipped: readonly string[] = []): ValidateResult {
  // A config not yet applied under v2 still holds v1 fields; validate against its migrated copy.
  const config = migratePolicy(stored, new Date(), skipped).config;
  if (!config.policy?.enabled) return { ok: false, setupPolicy: true, toolError: NO_POLICY_ERROR };
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > REQUEST_CHANGES_MAX) {
    return fail(`changes must be a list of 1 to ${REQUEST_CHANGES_MAX} { row, capability, decision } items. Split bigger requests.`);
  }
  const rows = effectivePolicy(config, skipped).map((r) => r.row);
  const out: PolicyChange[] = [];
  const already: string[] = [];
  const seen = new Set<string>();
  let next = config;
  for (const c of changes) {
    if (!isRecord(c)) return fail("each change must be an object { row, capability, decision }.");
    const { row, capability: cap, decision } = c;
    if (typeof row === "string" && skipped.includes(row) && !rows.includes(row)) return fail(`${skippedRowError(row)}.`);
    if (typeof row !== "string" || !rows.includes(row)) return fail(`unknown row "${String(row)}". Use the worker's role name: ${rows.join(", ")}.`);
    if (!isCapability(cap)) return fail(`unknown capability "${String(cap)}". Use one of: ${CAPABILITIES.join(", ")}.`);
    if (!isDecision(decision)) return fail(`unknown decision "${String(decision)}". Use one of: ${DECISIONS.join(", ")}.`);
    if (seen.has(`${row}.${cap}`)) return fail(`${row}.${cap} is listed twice; send each cell once.`);
    seen.add(`${row}.${cap}`);
    const before = cellValue(config, row, cap)!;
    if (before === decision) {
      already.push(`${row}.${cap} is already ${decision}`);
      continue;
    }
    try {
      next = setCell(next, row, cap, decision, skipped); // the same floors and checks as the Policy page
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      return fail(`${row}.${cap} → ${decision} was refused: ${err.message}. Ask the owner in your report.`);
    }
    out.push({ row, capability: cap, decision, before });
  }
  if (out.length) return { ok: true, changes: out };
  return {
    ok: true, alreadySet: true,
    message: `${already.join("; ")}, so a request won't help. The block came from another rule (outside the project, uncertain shell text or an owner-only step); read the deny reason.`,
  };
}

const HIGH_RISK: readonly Capability[] = ["shell", "web", "mcp", "push", "secrets", "control", "delete"];

/** Card badge: high = allow on shell, web, mcp, push, secrets, control or delete; medium = any other allow; low = ask, deny or default. */
export function riskOf(change: Pick<PolicyChange, "capability" | "decision">): "low" | "medium" | "high" {
  if (change.decision !== "allow") return "low";
  return HIGH_RISK.includes(change.capability) ? "high" : "medium";
}

/** A new pending request from validated changes; the reason is cut at REQUEST_REASON_MAX. */
export function newRequest(
  input: { changes: PolicyChange[]; reason: string; source?: PolicyRequest["source"]; managerId?: string; blocked?: PolicyRequest["blocked"] },
  now: Date,
): PolicyRequest {
  const req: PolicyRequest = {
    id: crypto.randomUUID(), createdAt: now.toISOString(), source: input.source ?? "manager", changes: structuredClone(input.changes),
    reasons: [input.reason.trim().slice(0, REQUEST_REASON_MAX)], count: 1, status: "pending",
  };
  if (input.managerId) req.managerId = input.managerId;
  if (input.blocked) req.blocked = { ...input.blocked };
  return req;
}

const sameChanges = (a: PolicyChange[], b: PolicyChange[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.row === x.row && y.capability === x.capability && y.decision === x.decision));

export type CoalesceResult = { ok: true; requests: PolicyRequest[]; request: PolicyRequest; merged: boolean } | { ok: false; toolError: string };

/**
 * Adds `req` to `requests`: merged into a pending request with the same cells and decisions (reasons appended, newest
 * REQUEST_REASONS_MAX kept, count summed), else appended, unless REQUESTS_PENDING_MAX are already pending.
 */
export function coalesce(requests: PolicyRequest[], req: PolicyRequest): CoalesceResult {
  const i = requests.findIndex((r) => r.status === "pending" && sameChanges(r.changes, req.changes));
  if (i >= 0) {
    const old = requests[i]!;
    const merged: PolicyRequest = {
      ...old, reasons: [...old.reasons, ...req.reasons].slice(-REQUEST_REASONS_MAX), count: old.count + req.count,
      ...(req.blocked ? { blocked: req.blocked } : {}),
    };
    return { ok: true, requests: requests.map((r, j) => (j === i ? merged : r)), request: merged, merged: true };
  }
  if (requests.filter((r) => r.status === "pending").length >= REQUESTS_PENDING_MAX) {
    return fail("too many pending requests; wait for the owner. Don't retry the blocked step; continue other work.");
  }
  return { ok: true, requests: [...requests, req], request: req, merged: false };
}
