import type { Database } from "bun:sqlite";
import { hostBudgetState } from "../commands/dashboard.budget.tick.ts";
import { applyConfig } from "../config/config.apply.ts";
import { smartSettings, nextBudgetOverride } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall, HostResult } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { budgetView } from "./smart.budget.api.ts";
import { bad, isObj, putSmart, SMART_PATH } from "./smart.settings.api.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// v0.7.0 Smart routes, before the managers module so /api/managers/:id/model is claimed here. Reads work read-only and host-down.
//   GET  /api/budget              state + settings + override (+ resolved smart settings and the config etag)
//   PUT  /api/smart               see smart.settings.api.ts
//   POST /api/budget/override     { confirm: true } adds +$5 today, then pushes budget.state to the host (best effort: `pushed`)
//   GET  /api/triage/stats        { decisions, agreement, available, today?: { calls, spentUsd } }
//   POST /api/managers/:id/model  { model: string | null } proxies the host verb `model`
// Triage auto: stats come from the host verb `triage.stats` ({ available: false } while the host is down), and the PUT still
// needs `confirm: true` plus triageAutoEligible(stats). Never silent.

/** `today` is the host triager's calls and cost since local midnight; absent while the host is down. */
export interface TriageStats { decisions: number; agreement: number; available: boolean; today?: { calls: number; spentUsd: number } }
export interface SmartDeps { call: (req: HostCall) => Promise<unknown>; stats: () => Promise<TriageStats>; now: () => Date }

const PATHS = { budget: "/api/budget", override: "/api/budget/override", smart: SMART_PATH, stats: "/api/triage/stats" };
const MODEL_ROUTE = /^\/api\/managers\/([^/]+)\/model$/;

async function postOverride(db: Database, body: unknown, deps: SmartDeps): Promise<Response> {
  if (!isObj(body) || body.confirm !== true) return bad("confirm: true is required");
  const now = deps.now();
  try {
    await applyConfig((config) => {
      const current = smartSettings(config, now).settings.budgetOverride;
      return { ...config, smart: { ...(config.smart ?? {}), budgetOverride: nextBudgetOverride(current, now) } } as Config;
    });
    const view = await budgetView(db, now);
    const { state } = view;
    const pushed = await deps.call({ verb: "budget.state", args: { state: hostBudgetState(state, view.smart) } }).then(() => true, (e: unknown) => {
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
    return { decisions: s.decisions, agreement: s.agreement, available: true, ...(s.today ? { today: s.today } : {}) };
  } catch (e) {
    if (e instanceof HostDownError || e instanceof HostCallError) return { decisions: 0, agreement: 0, available: false };
    throw e;
  }
}

export const smartModule: ApiModule = makeSmartModule({ call: (req) => hostCall(req), stats: () => hostTriageStats(), now: () => new Date() });
