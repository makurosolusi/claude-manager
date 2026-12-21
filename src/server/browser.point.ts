import type { BrowserDeps } from "../browser/browser.deps.ts";
import { NAME_MAX } from "../browser/browser.gate.ts";
import { maskRemembered } from "../browser/browser.mask.ts";
import { isSessionId, readSession, updateSession } from "../browser/browser.registry.ts";
import type { Runner } from "../browser/browser.runner.ts";
import { CDP_MAX_MESSAGE_BYTES, isLocalCdpUrl } from "./browser.cdp.ts";
import { cdpUrlOf } from "./browser.tabs.ts";
import { fail, STATUS } from "./policy.api.ts";

// POST /api/browser/sessions/:id/point { x, y } -> { pointed } (owner only; routed and guarded by browser.api.ts)
// "Klik yang ini": the owner Alt-clicks (or uses Point) in the live view. Instead of a click, the server finds the element
// under that page point over CDP (DOM.getNodeForLocation, then its accessibility role and name) and keeps
// "button "Sign in"" on the session; the agent's next browser command prints it (browser.act.ts). Only the methods in
// POINT_CDP_METHODS are sent: nothing that changes the page, no script. An input's value is never read: a password
// field is named "password field", any other element by its role and accessible name.

export const POINT_RE = /^\/api\/browser\/sessions\/([^/]+)\/point$/;
/** The only CDP methods the point lookup may send. */
export const POINT_CDP_METHODS: readonly string[] = ["Target.attachToTarget", "DOM.getNodeForLocation", "DOM.describeNode", "Accessibility.getPartialAXTree"];
/** The whole lookup must answer within this. */
export const POINT_TIMEOUT_MS = 5000;
/** Page points beyond this (CSS pixels) are refused. */
const MAX_COORD = 20_000;
const BAD_GATEWAY = 502;

/** What was found under the point. */
export interface PointHit {
  role: string;
  name: string;
  password: boolean;
}

/** One CDP command as JSON, only for an allowed method. */
export function pointCdpMessage(id: number, method: string, params: object, sessionId?: string): string {
  if (!POINT_CDP_METHODS.includes(method)) throw new Error(`the point lookup may not send ${method}`);
  return JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
}

/** "button "Sign in"", "password field" or "link": what the agent is told; masked and cut short. */
export function pointText(hit: PointHit, mask: (t: string) => string = (t) => t): string {
  if (hit.password) return "password field";
  const name = mask(hit.name.replace(/\s+/g, " ").trim()).slice(0, NAME_MAX);
  return name ? `${hit.role} "${name}"` : hit.role;
}

type Msg = { id?: number; result?: Record<string, any>; error?: { message?: string } };
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The element under page point (x, y) of CDP target `targetId`; throws with the step that failed. */
export async function resolvePoint(wsUrl: string, targetId: string, x: number, y: number, timeoutMs = POINT_TIMEOUT_MS): Promise<PointHit> {
  if (!isLocalCdpUrl(wsUrl)) throw new Error("the browser address is not a local ws:// url");
  const ws = new WebSocket(wsUrl);
  const waiting = new Map<number, (m: Msg) => void>();
  let next = 1;
  let broken: Error | null = null;
  const breakAll = (err: Error) => {
    broken ??= err;
    for (const done of waiting.values()) done({ error: { message: err.message } });
  };
  ws.onmessage = (e) => {
    const raw = String(e.data);
    if (raw.length > CDP_MAX_MESSAGE_BYTES) return breakAll(new Error("a message was over the size cap"));
    let m: Msg;
    try {
      m = JSON.parse(raw) as Msg;
    } catch {
      return breakAll(new Error("a message was not JSON"));
    }
    if (m.id !== undefined) waiting.get(m.id)?.(m);
  };
  ws.onclose = () => breakAll(new Error("the connection closed"));
  const call = (method: string, params: object, sessionId?: string) =>
    new Promise<Record<string, any>>((resolve, reject) => {
      if (broken) return reject(broken);
      const id = next++;
      waiting.set(id, (m) => (waiting.delete(id), m.error ? reject(new Error(`${method}: ${str(m.error.message).slice(0, 200) || "failed"}`)) : resolve(m.result ?? {})));
      ws.send(pointCdpMessage(id, method, params, sessionId));
    });
  const timer = setTimeout(() => breakAll(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
  try {
    // Closing the socket at the end detaches the page session too.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no connection within ${timeoutMs} ms`)), timeoutMs);
      ws.onopen = () => (clearTimeout(t), resolve());
      ws.onerror = () => (clearTimeout(t), reject(new Error("could not connect")));
    });
    const sid = str((await call("Target.attachToTarget", { targetId, flatten: true })).sessionId);
    const loc = await call("DOM.getNodeForLocation", { x, y, includeUserAgentShadowDOM: false, ignorePointerEventsNone: true }, sid);
    const backendNodeId = loc.backendNodeId;
    if (typeof backendNodeId !== "number") throw new Error("nothing is under that point");
    const node = (await call("DOM.describeNode", { backendNodeId }, sid)).node ?? {};
    const attrs: unknown[] = Array.isArray(node.attributes) ? node.attributes : [];
    const typeAt = attrs.findIndex((a, i) => i % 2 === 0 && a === "type");
    const password = typeAt >= 0 && str(attrs[typeAt + 1]).toLowerCase() === "password";
    const ax = ((await call("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false }, sid)).nodes ?? [])[0] ?? {};
    const role = (!ax.ignored && str(ax.role?.value)) || str(node.localName) || "element";
    return { role, name: ax.ignored ? "" : str(ax.name?.value), password };
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

/** The CDP target id of the session's active tab (`tab list --json`), or null. */
export async function activeTargetOf(run: Runner, id: string): Promise<string | null> {
  const r = await run(["--session", id, "tab", "list", "--json"]);
  if (r.code !== 0) return null;
  try {
    const tabs = (JSON.parse(r.out) as { data?: { tabs?: { active?: unknown; targetId?: unknown }[] } }).data?.tabs;
    const t = Array.isArray(tabs) ? tabs.find((x) => x?.active === true) : undefined;
    return typeof t?.targetId === "string" ? t.targetId : null;
  } catch {
    return null; // not JSON: no active tab known
  }
}

export interface PointDeps {
  resolve: typeof resolvePoint;
  cdpUrl: typeof cdpUrlOf;
}
const realPoint: PointDeps = { resolve: resolvePoint, cdpUrl: cdpUrlOf };

/** Checks the body, finds the element and keeps it on the session; 400 bad body, 404 no session, 502 when the lookup failed. */
export async function pointRoute(id: string, body: unknown, deps: BrowserDeps, p: PointDeps = realPoint): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const { x, y } = (body ?? {}) as { x?: unknown; y?: unknown };
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_COORD;
  if (!ok(x) || !ok(y)) return fail(STATUS.badRequest, `x and y: expected page points 0-${MAX_COORD}`);
  const rec = readSession(id);
  if (!rec) return fail(STATUS.notFound, `no browser session ${id}`);
  let hit: PointHit;
  try {
    const target = await activeTargetOf(deps.run, id);
    if (!target) return fail(BAD_GATEWAY, `point in ${id}: no active tab found`);
    hit = await p.resolve(await p.cdpUrl(deps.run, id), target, Math.round(x), Math.round(y));
  } catch (err) {
    return fail(BAD_GATEWAY, `point in ${id}: ${(err as Error).message}`);
  }
  const text = pointText(hit, (t) => maskRemembered(rec.secrets, t));
  const pointed = { text, at: deps.now() };
  if (!updateSession(id, (s) => void (s.pointed = pointed))) return fail(STATUS.notFound, `browser session ${id} was closed`);
  return Response.json({ pointed });
}
