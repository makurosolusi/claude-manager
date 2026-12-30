// What "the new version works" means: the dashboard's own answer at /api/health (server/health.api.ts), read before the
// swap and after it, so that everything that worked before has to work again.

export type HealthCheckId = "engine" | "data" | "page";
export interface HealthCheck { id: HealthCheckId; ok: boolean; why?: string }
export interface Health { ok: boolean; version: string; checks: HealthCheck[] }

export const HEALTH_PATH = "/api/health";
/** Longer than the time one check may take (server/health.api.ts), so a slow check is answered as failed, not lost. */
const READ_TIMEOUT_MS = 5_000;

const BROKEN: Record<HealthCheckId, string> = { engine: "its engine did not answer", data: "it could not read your data", page: "its page did not load" };

const isHealth = (v: unknown): v is Health => {
  const h = v as Health | null;
  return typeof h?.version === "string" && Array.isArray(h.checks) && h.checks.every((c) => typeof c?.id === "string" && typeof c.ok === "boolean");
};

/** The dashboard's answer, or null: no such route (an older version), refused, not JSON, timed out. */
export async function readHealth(probeUrl: string, timeoutMs = READ_TIMEOUT_MS): Promise<Health | null> {
  try {
    const res = await fetch(`${probeUrl}${HEALTH_PATH}`, { signal: AbortSignal.timeout(timeoutMs) });
    const body: unknown = res.ok ? await res.json() : null;
    return isHealth(body) ? body : null;
  } catch {
    return null; // not up, or it answers something else: the caller then has only "the dashboard answers" to go by
  }
}

/** The first thing that worked before and does not now, in words for the owner; null when there is none. */
export function brokenSince(before: Health | null, after: Health): string | null {
  // Nothing known from before: only the page is certain to have to work.
  const must = before ? before.checks.filter((c) => c.ok).map((c) => c.id) : (["page"] as const);
  const id = must.find((want) => !after.checks.some((c) => c.id === want && c.ok));
  return id ? BROKEN[id] : null;
}

/** True when `after` is `version` and as healthy as `before`; without an answer nothing more than the present rule can be asked. */
export const healthyAgain = (before: Health | null, after: Health | null, version: string): boolean =>
  after === null || (after.version === version && brokenSince(before, after) === null);
