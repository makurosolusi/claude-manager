import type { Database } from "bun:sqlite";
import { applyConfig, assertEtag } from "../config/config.apply.ts";
import { smartSettings, nextBudgetOverride, triageAutoEligible } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { requestInfo } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { budgetState, budgetView } from "./smart.budget.api.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// v0.7.0 Smart routes, before the managers module so /api/managers/:id/model is claimed here. Reads work read-only and host-down.
//   GET  /api/budget              state + settings + override (+ resolved smart settings and the config etag)
//   PUT  /api/smart               If-Match; routing, planGuard, budget, triage; unknown key 400; stale 412; clamped numbers reported in `warnings`
//   POST /api/budget/override     { confirm: true } adds +$5 today, then pushes budget.state to the host (best effort: `pushed`)
//   GET  /api/triage/stats        { decisions, agreement, available }
//   POST /api/managers/:id/model  { model: string | null } proxies the host verb `model`
// Triage auto: stats come from the host verb `triage.stats` ({ available: false } while the host is down), and the PUT still
// needs `confirm: true` plus triageAutoEligible(stats). Never silent.

export interface TriageStats { decisions: number; agreement: number; available: boolean }
export interface SmartDeps { call: (req: HostCall) => Promise<unknown>; stats: () => Promise<TriageStats>; now: () => Date }

const PATHS = { budget: "/api/budget", override: "/api/budget/override", smart: "/api/smart", stats: "/api/triage/stats" };
const MODEL_ROUTE = /^\/api\/managers\/([^/]+)\/model$/;
const TOP = ["routing", "planGuard", "budget", "triage", "confirm"];
const BUDGET_KEYS = ["enabled", "dailyUsd", "weeklyUsd", "perManager"];
const TRIAGE_KEYS = ["mode", "dailyCap"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
class HttpValidation extends Error {} // a PUT value the settings resolver would not accept
const bad = (error: string) => fail(STATUS.badRequest, error);
const actedBy = (req: Request) => (requestInfo(req).loopback ? "loopback" : (deviceOf(req)?.id ?? "unknown"));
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

async function putSmart(req: Request, db: Database, body: unknown, deps: SmartDeps): Promise<Response> {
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
    return e instanceof HttpValidation ? bad(e.message) : errorResponse(e, `PUT ${PATHS.smart}`);
  }
}

async function postOverride(db: Database, body: unknown, deps: SmartDeps): Promise<Response> {
  if (!isObj(body) || body.confirm !== true) return bad("confirm: true is required");
  const now = deps.now();
  try {
    await applyConfig((config) => {
      const current = smartSettings(config, now).settings.budgetOverride;
      return { ...config, smart: { ...(config.smart ?? {}), budgetOverride: nextBudgetOverride(current, now) } } as Config;
    });
    const view = await budgetView(db, now);
    const state = budgetState(db, view.smart, now);
    const pushed = await deps.call({ verb: "budget.state", args: { state } }).then(() => true, (e: unknown) => {
      if (e instanceof HostDownError) return false; // host down: it enforces the next pushed state
      throw e;
    });
    return Response.json({ ...view, state, pushed });
  } catch (e) {
    return errorResponse(e, `POST ${PATHS.override}`);
  }
}

async function postModel(req: Request, pathname: string, body: unknown, deps: SmartDeps): Promise<Response> {
  const managerId = MODEL_ROUTE.exec(trim(pathname))![1]!;
  if (!isSafeSessionId(managerId)) return bad("invalid manager id");
  const model = isObj(body) ? body.model : undefined;
  if (model !== null && (typeof model !== "string" || !model.trim())) return bad("model: expected a model name or null");
  try {
    return Response.json(await deps.call({ verb: "model", args: { managerId, model: model === null ? null : (model as string).trim(), by: actedBy(req) } }));
  } catch (e) {
    if (e instanceof HostDownError) return hostDownResponse(e.message);
    if (e instanceof HostCallError) return fail(e.status, e.message);
    throw e;
  }
}

const isWritePath = (method: string, p: string) =>
  (method === "PUT" && p === PATHS.smart) || (method === "POST" && (p === PATHS.override || MODEL_ROUTE.test(p)));

/** The module, with the host caller, triage stats and clock injectable for tests. */
export function makeSmartModule(deps: SmartDeps): ApiModule {
  return {
    matches: (p) => Object.values(PATHS).includes(trim(p)) || MODEL_ROUTE.test(trim(p)),
    isWrite: (method, p) => isWritePath(method, trim(p)),
    read(db, url) {
      const p = trim(url.pathname);
      if (p === PATHS.budget) return budgetView(db, deps.now()).then((v) => Response.json(v), (e) => errorResponse(e, `GET ${p}`));
      if (p === PATHS.stats) return deps.stats().then((s) => Response.json(s));
      return undefined;
    },
    async write(req: Request, db: Database, pathname: string, session: WriteSession, port: number) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(req.method, trim(pathname)) });
      if (!checked.ok) return checked.res;
      if (trim(pathname) === PATHS.smart) return putSmart(req, db, checked.body, deps);
      if (trim(pathname) === PATHS.override) return postOverride(db, checked.body, deps);
      return postModel(req, pathname, checked.body, deps);
    },
  };
}

/** Shadow stats from the host (`triage.stats`); a down host (or one without the verb) reads as unavailable, so auto stays off. */
export async function hostTriageStats(call: SmartDeps["call"] = (req) => hostCall(req)): Promise<TriageStats> {
  try {
    const s = (await call({ verb: "triage.stats", args: {} })) as HostResult<"triage.stats">;
    return { decisions: s.decisions, agreement: s.agreement, available: true };
  } catch (e) {
    if (e instanceof HostDownError || e instanceof HostCallError) return { decisions: 0, agreement: 0, available: false };
    throw e;
  }
}

export const smartModule: ApiModule = makeSmartModule({ call: (req) => hostCall(req), stats: () => hostTriageStats(), now: () => new Date() });
