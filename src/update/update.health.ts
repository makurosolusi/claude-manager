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

/**
 * What asking gave: a health; "no-route", an answer from a dashboard that can't tell; null, no usable answer (refused,
 * timed out, 5xx, 403), which never counts as healthy.
 */
export type HealthAnswer = Health | "no-route" | null;

/** 404: a version without the route. 401: bound to a network address, every request without a paired device ends here. */
const CANNOT_TELL = new Set([401, 404]);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return "no-route"; // an older version answers every unknown path with its page
  }
}

export async function readHealth(probeUrl: string, timeoutMs = READ_TIMEOUT_MS): Promise<HealthAnswer> {
  try {
    const res = await fetch(`${probeUrl}${HEALTH_PATH}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (CANNOT_TELL.has(res.status)) return "no-route";
    if (!res.ok) return null;
    const body = parsed(await res.text());
    return body === "no-route" || isHealth(body) ? body : null;
  } catch {
    return null; // refused, cut off or timed out: the caller asks again
  }
}

/** The health in an answer, when it holds one. */
export const healthIn = (answer: HealthAnswer): Health | null => (answer === "no-route" ? null : answer);

/** The first thing that worked before and does not now, in words for the owner; null when there is none. */
export function brokenSince(before: Health | null, after: Health): string | null {
  // Nothing known from before: only the page is certain to have to work.
  const must = before ? before.checks.filter((c) => c.ok).map((c) => c.id) : (["page"] as const);
  const id = must.find((want) => !after.checks.some((c) => c.id === want && c.ok));
  return id ? BROKEN[id] : null;
}

/**
 * True when `after` is `version` and as healthy as `before`. A version that can't tell is accepted only when `before`
 * could not either, or `older`: going back, the earlier version may lack the route.
 */
export function healthyAgain(before: Health | null, after: HealthAnswer, version: string, older = false): boolean {
  if (after === null) return false;
  if (after === "no-route") return older || before === null;
  return after.version === version && brokenSince(before, after) === null;
}
