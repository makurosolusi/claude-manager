import type { Database } from "bun:sqlite";
import { applyConfig, assertEtag } from "../config/config.apply.ts";
import { smartSettings } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { callerOfRequest } from "./access.guard.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { type BudgetView, budgetView, type SavedOnly } from "./smart.budget.api.ts";
import { pushSaved } from "../commands/dashboard.budget.tick.ts";
import type { SmartDeps } from "./smart.api.ts";

// PUT /api/smart (split out of smart.api.ts): If-Match; routing, planGuard, budget; unknown key 400; stale 412;
// clamped numbers reported in `warnings`.

export const SMART_PATH = "/api/smart";
const TOP = ["routing", "planGuard", "budget", "goOn", "confirm"];
const GO_ON_KEYS = ["afterAdd", "newDay"];
const FORBIDDEN = 403;
const BUDGET_KEYS = ["enabled", "dailyUsd", "weeklyUsd", "perManager"];

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
class HttpValidation extends Error {} // a PUT value the settings resolver would not accept
export const bad = (error: string) => fail(STATUS.badRequest, error);
const unknownKey = (o: Record<string, unknown>, allowed: string[], where: string) => {
  const k = Object.keys(o).find((x) => !allowed.includes(x));
  return k ? bad(`${where}: unknown field "${k}"`) : undefined;
};

const withoutNulls = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

/**
 * Merges a validated PUT body into the raw `config.smart`; null removes the saved key. A saved limit pauses by itself
 * (config.smart.check.ts), so `enabled` changes only when it is sent.
 */
function mergeSmart(raw: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const budget = withoutNulls({ ...(isObj(raw.budget) ? raw.budget : {}), ...(isObj(b.budget) ? b.budget : {}) });
  const { confirm: _confirm, ...rest } = b;
  const goOn = { ...(isObj(raw.goOn) ? raw.goOn : {}), ...(isObj(b.goOn) ? b.goOn : {}) };
  return withoutNulls({ ...raw, ...rest, ...(b.budget ? { budget } : {}), ...(b.goOn ? { goOn } : {}) });
}

/** Warnings the PUT introduced (not already in config.json): clamps are reported, anything else is a 400. */
function newProblems(config: Config, next: Record<string, unknown>, now: Date): { clamped: string[]; invalid: string[] } {
  const before = new Set(smartSettings(config, now).warnings);
  const added = smartSettings({ ...config, smart: next } as Config, now).warnings.filter((w) => !before.has(w));
  return { clamped: added.filter((w) => w.includes("clamped")), invalid: added.filter((w) => !w.includes("clamped")) };
}

/** PUT /api/smart. */
export async function putSmart(req: Request, db: Database, body: unknown, deps: SmartDeps): Promise<Response> {
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  if (!isObj(body)) return bad("body must be a JSON object");
  let err = unknownKey(body, TOP, "body");
  if (!err && body.budget !== undefined) err = isObj(body.budget) ? unknownKey(body.budget, BUDGET_KEYS, "budget") : bad("budget: expected an object");
  if (!err && body.goOn !== undefined) err = isObj(body.goOn) ? unknownKey(body.goOn, GO_ON_KEYS, "goOn") : bad("goOn: expected an object");
  if (!err && body.goOn !== undefined && callerOfRequest(req)?.agent) err = fail(FORBIDDEN, "Only the owner decides whether work goes on by itself after a spending pause");
  if (err) return err;
  const now = deps.now();
  try {
    await assertEtag(ifMatch); // 412 before the stats call; applyConfig re-checks under the lock
    let clamped: string[] = [];
    let view!: BudgetView | undefined; // unset when it could not be read after the save; stamped under the lock, after the write: no older state can pass for newer
    await applyConfig((config) => {
      const next = mergeSmart(isObj(config.smart) ? (config.smart as Record<string, unknown>) : {}, body);
      const found = newProblems(config, next, now);
      if (found.invalid.length) throw new HttpValidation(found.invalid.join("; "));
      clamped = found.clamped;
      return { ...config, smart: next } as Config;
    }, { expectedEtag: ifMatch, skipUnchanged: true, underLock: async () => { view = await budgetView(db, deps.now()); } });
    if (!view) return Response.json({ pushed: false, warnings: clamped } satisfies SavedOnly);
    // Routing and the plan guard too: the host rewrites its mod state from the config when a state arrives.
    const pushed = await pushSaved(deps.call, view.state, view.smart);
    return Response.json({ ...view, pushed, warnings: clamped });
  } catch (e) {
    return e instanceof HttpValidation ? bad(e.message) : errorResponse(e, `PUT ${SMART_PATH}`);
  }
}
