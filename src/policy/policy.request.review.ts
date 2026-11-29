import type { Config } from "../config/config.store.ts";
import type { EscalateDenyCount } from "../db/policy.repository.ts";
import { previewPolicy, type SettingsChange } from "./policy.apply.ts";
import { effectivePolicy, matrixOf } from "./policy.effective.ts";
import { CAPABILITIES, isCapability, MAIN_ROW, OWNER_ONLY_CAPS } from "./policy.presets.ts";
import { cellValue, setCell } from "./policy.service.ts";
import type { Capability, Decision, PolicyChange, PolicyRequest } from "./policy.types.ts";

// Policy change requests (spec PLAN/10 §8), after filing: staleness, the approval preview and the deny watcher. Pure logic.

/** Watcher: escalate denies on one row.cap within WATCH_WINDOW_MS that file a request. */
export const WATCH_MIN_DENIES = 3;
export const WATCH_WINDOW_MS = 30 * 60_000;
/** Watcher: a request denied this recently keeps the watcher quiet for that cell. */
export const WATCH_DENIED_QUIET_MS = 24 * 3_600_000;

/** Changes whose cell no longer holds the value it had at filing (non-empty = 409 with a fresh preview). */
export const staleChanges = (config: Config, req: Pick<PolicyRequest, "changes">): PolicyChange[] =>
  req.changes.filter((c) => c.before !== undefined && cellValue(config, c.row, c.capability) !== c.before);

export interface CellDiff { row: string; capability: Capability; before: Decision; after: Decision }
export interface RequestPreview {
  /** Every snapshot cell the approval changes. */
  cells: CellDiff[];
  /** Settings lines of the apply (`previewPolicy`), unchanged ones included. */
  settings: SettingsChange[];
  /** The settings lines are the same as a re-apply without the request: only the snapshot changes. */
  snapshotOnly: boolean;
  etag: string;
}

/** What approving `req` would write, through the Policy page preview path; writes nothing. Throws like `setCell`/`previewPolicy`. */
export async function previewRequest(config: Config, req: Pick<PolicyRequest, "changes">): Promise<RequestPreview> {
  const next = req.changes.reduce((c, ch) => setCell(c, ch.row, ch.capability, ch.decision), config);
  // `set` in a plan also means "already ours, unchanged", so compare against a re-apply of the current config.
  const [plan, current] = await Promise.all([previewPolicy(next), previewPolicy(config)]);
  const before = matrixOf(effectivePolicy(config));
  const cells: CellDiff[] = [];
  for (const [row, after] of Object.entries(matrixOf(plan.rows))) {
    for (const cap of CAPABILITIES) {
      const was = Object.hasOwn(before, row) ? before[row]![cap] : "default";
      if (was !== after[cap]) cells.push({ row, capability: cap, before: was, after: after[cap] });
    }
  }
  return { cells, settings: plan.changes, snapshotOnly: Bun.deepEquals(plan.changes, current.changes), etag: plan.etag };
}

export interface WatcherCandidate { change: PolicyChange; count: number; reason: string }

/**
 * Watcher (§8, no model): `counts` (escalateDenyCounts over the last WATCH_WINDOW_MS) with at least WATCH_MIN_DENIES on
 * a worker row.cap, and no pending request or one denied within WATCH_DENIED_QUIET_MS for that cell, each become an
 * allow request to file. Owner-only capabilities and `delegated` ones (the manager's own job to grant) are skipped.
 */
export function watcherCandidates(counts: EscalateDenyCount[], requests: PolicyRequest[], now: Date, delegated: readonly string[] = []): WatcherCandidate[] {
  const quietFrom = now.getTime() - WATCH_DENIED_QUIET_MS;
  const covered = (row: string, cap: string) =>
    requests.some((r) => r.changes.some((c) => c.row === row && c.capability === cap) &&
      (r.status === "pending" || (r.status === "denied" && Date.parse(r.answeredAt ?? r.createdAt) >= quietFrom)));
  const minutes = Math.round(WATCH_WINDOW_MS / 60_000);
  return counts
    .filter((c) => c.count >= WATCH_MIN_DENIES && c.role !== MAIN_ROW && isCapability(c.cap) && !OWNER_ONLY_CAPS.includes(c.cap) && !delegated.includes(c.cap))
    .filter((c) => !covered(c.role, c.cap))
    .map((c) => ({
      change: { row: c.role, capability: c.cap as Capability, decision: "allow" as const },
      count: c.count,
      reason: `${c.role} was blocked ${c.count} times on ${c.cap} in ${minutes} min`,
    }));
}
