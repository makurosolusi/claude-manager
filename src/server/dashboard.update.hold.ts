import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/update/hold {tab, busy}: an open tab says "a restart would cut something here" (a voice conversation, a recording,
// an upload, text being typed), and takes it back when idle. The dashboard's own restart after an update waits for it
// (commands/dashboard.update.tick.ts). Memory only; no text or reason is taken.

export const HOLD_PATH = "/api/update/hold";
/** A hold that is not renewed ends: a background tab's timers run once a minute, and a closed tab must not block for longer. */
export const HOLD_MS = 3 * 60_000;
const MAX_HOLDS = 100;
/** The random id a tab gives itself. */
const TAB = /^[0-9a-f-]{8,36}$/;
const HTTP = { badRequest: 400, forbidden: 403 } as const;

/** Tab id to the end of its hold, on the monotonic clock: a computer that slept must not wake with every hold expired. */
const holds = new Map<string, number>();

export function setHold(tab: string, busy: boolean, now = performance.now()): void {
  if (!busy) holds.delete(tab);
  else if (holds.has(tab) || holds.size < MAX_HOLDS) holds.set(tab, now + HOLD_MS); // a full map holds already
}

/** True while any tab is busy. */
export function isHeld(now = performance.now()): boolean {
  for (const [tab, until] of holds) if (until <= now) holds.delete(tab);
  return holds.size > 0;
}

export const resetHolds = (): void => holds.clear();

const fail = (status: number, error: string) => Response.json({ error }, { status });
const trim = (p: string) => p.replace(/\/+$/, "");

export const updateHoldModule: ApiModule = {
  matches: (p) => trim(p) === HOLD_PATH,
  isWrite: (method, p) => method === "POST" && trim(p) === HOLD_PATH,
  read: () => undefined,
  write: async (req, _db, _pathname, session, port) => {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!checked.ok) return checked.res;
    if (callerOfRequest(req)?.agent) return fail(HTTP.forbidden, "Only an open dashboard tab says it is busy");
    const { tab, busy } = (checked.body ?? {}) as { tab?: unknown; busy?: unknown };
    if (typeof tab !== "string" || !TAB.test(tab) || typeof busy !== "boolean") return fail(HTTP.badRequest, "expected { tab, busy }");
    setHold(tab, busy);
    return Response.json({ ok: true });
  },
};
