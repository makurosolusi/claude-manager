import type { Database } from "bun:sqlite";
import { pushSaved } from "../commands/dashboard.budget.tick.ts";
import { applyConfig } from "../config/config.apply.ts";
import { ROLE_EFFORTS } from "../config/config.roles.ts";
import { smartSettings, nextBudgetOverride } from "../config/config.smart.ts";
import type { Config } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall, ManagerRecord } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse, fail, trim } from "./policy.api.ts";
import { privateRecord } from "./privacy.state.ts";
import { type BudgetView, budgetView, type SavedOnly } from "./smart.budget.api.ts";
import { bad, isObj, putSmart, SMART_PATH } from "./smart.settings.api.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// v0.7.0 Smart routes, before the managers module so /api/managers/:id/{model,effort} are claimed here. Reads work read-only and host-down.
//   GET  /api/budget              state + settings + override (+ resolved smart settings and the config etag)
//   PUT  /api/smart               see smart.settings.api.ts
//   POST /api/budget/override     { confirm: true } adds +$5 today, then pushes budget.state to the host (best effort: `pushed`)
//   POST /api/managers/:id/model  { model: string | null } proxies the host verb `model`
//   POST /api/managers/:id/effort { effort: string | null } proxies the host verb `effort`

export interface SmartDeps { call: (req: HostCall) => Promise<unknown>; now: () => Date }

const PATHS = { budget: "/api/budget", override: "/api/budget/override", smart: SMART_PATH };
const PICK_ROUTE = /^\/api\/managers\/([^/]+)\/(model|effort)$/;

/** `his`: the owner's own press, not an agent's call: only that lets work the limit cut go on by itself. */
async function postOverride(db: Database, body: unknown, deps: SmartDeps, his: boolean): Promise<Response> {
  if (!isObj(body) || body.confirm !== true) return bad("confirm: true is required");
  const now = deps.now();
  let view!: BudgetView | undefined; // unset when it could not be read after the save; stamped under the lock, after the write: no older state can pass for newer
  try {
    await applyConfig((config) => {
      const current = smartSettings(config, now).settings.budgetOverride;
      return { ...config, smart: { ...(config.smart ?? {}), budgetOverride: nextBudgetOverride(current, now, his) } } as Config;
    }, { underLock: async () => { view = await budgetView(db, deps.now()); } });
    if (!view) return Response.json({ pushed: false, warnings: [] } satisfies SavedOnly);
    // From here the +$5 is saved: a host that refuses it is never an error, or a retry would add it twice.
    return Response.json({ ...view, pushed: await pushSaved(deps.call, view.state, view.smart) });
  } catch (e) {
    return errorResponse(e, `POST ${PATHS.override}`);
  }
}

async function postPick(req: Request, pathname: string, body: unknown, deps: SmartDeps): Promise<Response> {
  const [, managerId, key] = PICK_ROUTE.exec(trim(pathname)) as unknown as [string, string, "model" | "effort"];
  if (!isSafeSessionId(managerId)) return bad("invalid manager id");
  const value = isObj(body) ? body[key] : undefined;
  if (key === "model" && value !== null && (typeof value !== "string" || !value.trim())) return bad("model: expected a model name or null");
  if (key === "effort" && value !== null && (typeof value !== "string" || !ROLE_EFFORTS.includes(value))) return bad(`effort: expected one of ${ROLE_EFFORTS.join(", ")} or null`);
  const pick = value === null ? null : (value as string).trim();
  const by = actedBy(req);
  const shown = (rec: unknown) => (isObj(rec) && typeof rec.cwd === "string" ? privateRecord(rec as unknown as ManagerRecord) : rec);
  try {
    const refused = await crossProjectResponse(callerOfRequest(req), { managerId }, listVia(deps.call)); // T-854
    if (refused) return refused;
    const out = await deps.call(key === "model" ? { verb: "model", args: { managerId, model: pick, by } } : { verb: "effort", args: { managerId, effort: pick, by } });
    return Response.json(key === "effort" && isObj(out) ? { ...out, manager: shown(out.manager) } : shown(out));
  } catch (e) {
    if (e instanceof HostDownError) return hostDownResponse(e.message);
    if (e instanceof HostCallError) return fail(e.status, e.message);
    throw e;
  }
}

const isWritePath = (method: string, p: string) =>
  (method === "PUT" && p === PATHS.smart) || (method === "POST" && (p === PATHS.override || PICK_ROUTE.test(p)));

/** The module, with the host caller and clock injectable for tests. */
export function makeSmartModule(deps: SmartDeps): ApiModule {
  return {
    matches: (p) => Object.values(PATHS).includes(trim(p)) || PICK_ROUTE.test(trim(p)),
    isWrite: (method, p) => isWritePath(method, trim(p)),
    read(db, url) {
      const p = trim(url.pathname);
      if (p === PATHS.budget) return budgetView(db, deps.now()).then((v) => Response.json(v), (e) => errorResponse(e, `GET ${p}`));
      return undefined;
    },
    async write(req: Request, db: Database, pathname: string, session: WriteSession, port: number) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(req.method, trim(pathname)) });
      if (!checked.ok) return checked.res;
      if (trim(pathname) === PATHS.smart) return putSmart(req, db, checked.body, deps);
      if (trim(pathname) === PATHS.override) return postOverride(db, checked.body, deps, !callerOfRequest(req)?.agent);
      return postPick(req, pathname, checked.body, deps);
    },
  };
}

export const smartModule: ApiModule = makeSmartModule({ call: (req) => hostCall(req), now: () => new Date() });
