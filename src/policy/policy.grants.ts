import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { SESSION_ID_RE } from "./policy.agents.ts";
import { isCapability, MAIN_ROW } from "./policy.presets.ts";
import type { Capability, DelegateScope, Grant, PolicyFs } from "./policy.types.ts";

// Manager grants (v0.7.0): a manager lifts a worker's ask/default cell for a while. A grant never lifts a floor (secret,
// app dir, host control, agent control, cm tools), compound shell, outside-project or uncertain text (policy.eval.ts).
// Hook fast path: light imports only.

export const GRANTS_VERSION = 1;
/** A grants file is a few small records; anything bigger is not ours, so no grant applies. */
export const GRANTS_MAX_CHARS = 16 * 1024;
/** Grant length when the manager names none. */
export const DEFAULT_GRANT_TTL_MIN = 120;
/** No grant may last longer than this, whatever `maxTtlMin` says; the hook ignores a grant that reaches past it. */
export const GRANT_TTL_MAX_MIN = 1440;
const MINUTE_MS = 60_000;
/** Rows a grant never targets: the owner's session and the manager itself. */
export const NO_GRANT_ROWS: readonly string[] = [MAIN_ROW, "manager"];
/**
 * In bypassPermissions mode the owner handed everything to the manager, so owner-only actions (push, publish, deploy,
 * release, rm -r: the `push` capability) become grantable without being listed in `policy.delegation.caps`.
 */
export const BYPASS_CAP: Capability = "push";
export const BYPASS_MODE = "bypassPermissions";

/** `host/grants/<managerId>.json`, keyed by the manager's session id. */
export const grantsPath = (managerId: string) => join(appDir(), "host", "grants", `${managerId}.json`);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isCaps = (v: unknown): v is Capability[] => Array.isArray(v) && v.every(isCapability);
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** True for a well-formed grant record. */
export function isGrant(v: unknown): v is Grant {
  if (!isRecord(v) || !isText(v.id) || !isText(v.agentType) || !isCaps(v.caps)) return false;
  if (v.agentId !== undefined && !isText(v.agentId)) return false;
  return isTime(v.until) && isTime(v.at) && typeof v.reason === "string" && typeof v.by === "string";
}

/** Snapshot `delegate` field: undefined when missing; throws `policy snapshot: bad delegate` when malformed. */
export function parseDelegate(raw: unknown): DelegateScope | undefined {
  if (raw === undefined) return undefined;
  const bad = new Error("policy snapshot: bad delegate");
  if (!isRecord(raw) || typeof raw.enabled !== "boolean" || !isCaps(raw.caps)) throw bad;
  if (raw.managers !== undefined && (!isRecord(raw.managers) || !Object.values(raw.managers).every(isCaps))) throw bad;
  if (raw.maxTtlMin !== undefined && (!Number.isInteger(raw.maxTtlMin) || (raw.maxTtlMin as number) < 1)) throw bad;
  return raw as unknown as DelegateScope;
}

/**
 * Capabilities `managerId` may grant now: none when delegation is off, else `caps` narrowed by its `managers` entry;
 * plus BYPASS_CAP in bypass. `push` listed in the config never counts outside bypass.
 */
export function grantScope(delegate: DelegateScope | undefined, managerId: unknown, bypass: boolean): Capability[] {
  if (!delegate?.enabled) return [];
  const own = typeof managerId === "string" && delegate.managers && Object.hasOwn(delegate.managers, managerId) ? delegate.managers[managerId] : undefined;
  const caps = (own ? delegate.caps.filter((c) => own.includes(c)) : delegate.caps).filter((c) => c !== BYPASS_CAP);
  return bypass ? [...caps, BYPASS_CAP] : caps;
}

/** Grants in the manager's file; empty when missing, oversized, malformed or unreadable (fail safe: no grant). */
export function readGrants(fs: PolicyFs, managerId: unknown): Grant[] {
  if (typeof managerId !== "string" || !SESSION_ID_RE.test(managerId)) return [];
  try {
    const text = fs.readText(grantsPath(managerId));
    if (text === null || text.length > GRANTS_MAX_CHARS) return [];
    const file: unknown = JSON.parse(text);
    if (!isRecord(file) || file.version !== GRANTS_VERSION || !Array.isArray(file.grants)) return [];
    return file.grants.filter(isGrant);
  } catch {
    // Fail safe: a bad or unreadable grants file means no grant, so the worker's cell decides as if none existed.
    return [];
  }
}

/** What a grant must match: the manager's session, the worker's row and hook identity, the capability, the time. */
export interface GrantQuery {
  managerId: unknown;
  row: string;
  agentType: unknown;
  agentId: unknown;
  cap: Capability;
  scope: Capability[];
  /** The snapshot's `delegate.maxTtlMin` (minutes); undefined or above GRANT_TTL_MAX_MIN reads as GRANT_TTL_MAX_MIN. */
  maxTtlMin: number | undefined;
  now: Date;
}

/**
 * The first grant that lifts `cap` for this worker, or null. It must name the hook's `agent_type` (or the row), its
 * `agentId` when set, include `cap`, be unexpired, and neither its lifetime (`until - at`) nor its remaining time
 * (`until - now`) may exceed `maxTtlMin` (so a lowered `maxTtlMin` cuts long grants off at once, and a future `at` can't
 * stretch one). `cap` must be in the manager's current scope (so narrowing the scope cuts grants off at once). Rows
 * main/manager never match.
 */
export function findGrant(fs: PolicyFs, q: GrantQuery): Grant | null {
  if (NO_GRANT_ROWS.includes(q.row) || !q.scope.includes(q.cap)) return null;
  const now = q.now.getTime();
  for (const g of readGrants(fs, q.managerId)) {
    if (NO_GRANT_ROWS.includes(g.agentType) || (g.agentType !== q.agentType && g.agentType !== q.row)) continue;
    if (g.agentId !== undefined && g.agentId !== q.agentId) continue;
    const until = Date.parse(g.until);
    const max = Math.min(q.maxTtlMin ?? GRANT_TTL_MAX_MIN, GRANT_TTL_MAX_MIN) * MINUTE_MS;
    if (until <= now || until - now > max || until - Date.parse(g.at) > max || !g.caps.includes(q.cap)) continue;
    return g;
  }
  return null;
}
