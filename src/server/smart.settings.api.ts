import type { Database } from "bun:sqlite";
import { applyConfig, assertEtag } from "../config/config.apply.ts";
import { smartSettings, triageAutoEligible } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { budgetView } from "./smart.budget.api.ts";
import type { SmartDeps } from "./smart.api.ts";

// PUT /api/smart (split out of smart.api.ts): If-Match; routing, planGuard, budget, triage; unknown key 400; stale 412;
// clamped numbers reported in `warnings`. Triage auto needs `confirm: true` plus triageAutoEligible(stats). Never silent.

export const SMART_PATH = "/api/smart";
const TOP = ["routing", "planGuard", "budget", "triage", "confirm"];
const BUDGET_KEYS = ["enabled", "dailyUsd", "weeklyUsd", "perManager"];
const TRIAGE_KEYS = ["mode", "dailyCap"];

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
class HttpValidation extends Error {} // a PUT value the settings resolver would not accept
export const bad = (error: string) => fail(STATUS.badRequest, error);
const unknownKey = (o: Record<string, unknown>, allowed: string[], where: string) => {
  const k = Object.keys(o).find((x) => !allowed.includes(x));
  return k ? bad(`${where}: unknown field "${k}"`) : undefined;
};

/** Merges a validated PUT body into the raw `config.smart`; `weeklyUsd: null` clears the weekly limit. */
function mergeSmart(raw: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const budget = { ...(isObj(raw.budget) ? raw.budget : {}), ...(isObj(b.budget) ? b.budget : {}) };
  if (budget.weeklyUsd === null) delete budget.weeklyUsd;
  const triage = { ...(isObj(raw.triage) ? raw.triage : {}), ...(isObj(b.triage) ? b.triage : {}) };
  const { confirm: _confirm, ...rest } = b;
  return { ...raw, ...rest, ...(b.budget ? { budget } : {}), ...(b.triage ? { triage } : {}) };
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
  for (const [key, allowed] of [["budget", BUDGET_KEYS], ["triage", TRIAGE_KEYS]] as const) {
    if (err || body[key] === undefined) continue;
    err = isObj(body[key]) ? unknownKey(body[key], [...allowed], key) : bad(`${key}: expected an object`);
  }
  if (err) return err;
  const now = deps.now();
  const wantsAuto = isObj(body.triage) && body.triage.mode === "auto";
  if (wantsAuto && body.confirm !== true) return bad("triage.mode auto needs confirm: true");
  try {
    await assertEtag(ifMatch); // 412 before the stats call; applyConfig re-checks under the lock
    if (wantsAuto) {
      const s = await deps.stats();
      if (!s.available || !triageAutoEligible(s.decisions, s.agreement)) return fail(STATUS.conflict, "triage auto is not available: not enough shadow decisions or agreement");
    }
    let clamped: string[] = [];
    await applyConfig((config) => {
      const next = mergeSmart(isObj(config.smart) ? (config.smart as Record<string, unknown>) : {}, body);
      const found = newProblems(config, next, now);
      if (found.invalid.length) throw new HttpValidation(found.invalid.join("; "));
      clamped = found.clamped;
      return { ...config, smart: next } as Config;
    }, { expectedEtag: ifMatch, skipUnchanged: true });
    return Response.json({ ...(await budgetView(db, now)), warnings: clamped });
  } catch (e) {
    return e instanceof HttpValidation ? bad(e.message) : errorResponse(e, `PUT ${SMART_PATH}`);
  }
}
