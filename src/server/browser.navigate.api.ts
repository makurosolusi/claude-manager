import { auditBrowser, exitNote, hostPath } from "../browser/browser.audit.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { openPage } from "../browser/browser.goto.ts";
import { captureThumb, isNavigation } from "../browser/browser.history.ts";
import { isSessionId, readSession, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import { checkUrl } from "../browser/browser.session.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import type { Caller } from "../control/control.caller.ts";
import { MAX_NAV_URL_CHARS } from "./browser.nav.ts";
import { fail, STATUS } from "./policy.api.ts";

// POST /api/browser/sessions/:id/navigate { url } -> { session } (owner only; routed and guarded by browser.api.ts)
// Sends a session the owner holds to another page, as the address bar does: a chat link opens in the session that is already
// open instead of failing because its profile is busy. One audit line and ledger row ("open"), like any other verb.

export const NAVIGATE_RE = /^\/api\/browser\/sessions\/([^/]+)\/navigate$/;
const BAD_GATEWAY = 502;
const MAX_ERROR_CHARS = 200;

/** The first line of a failure, with no credentials in URLs and no local absolute paths. */
const redact = (text: string): string =>
  (text.trim().split("\n")[0] ?? "").replace(/(\w+:\/\/)[^\s/@]+@/g, "$1").replace(/(^|[\s("'=])\/[^\s"')]+/g, "$1<path>").slice(0, MAX_ERROR_CHARS);

/** Checks the body and goes to the page; 400 on a bad id or address, 404 for no such session, 409 while the agent has control or on a Log in session. */
export async function navigateRoute(id: string, body: unknown, caller: Caller, deps: BrowserDeps, view: (s: StoredSession) => unknown): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const raw = (body as { url?: unknown } | null)?.url;
  if (typeof raw !== "string" || !raw) return fail(STATUS.badRequest, "url: expected a string");
  if (raw.length > MAX_NAV_URL_CHARS) return fail(STATUS.badRequest, `url: over ${MAX_NAV_URL_CHARS} characters`);
  let href: string;
  try {
    href = checkUrl(raw).href;
  } catch (err) {
    return fail(STATUS.badRequest, `url: ${redact((err as Error).message)}`);
  }
  const rec = readSession(id);
  if (!rec) return fail(STATUS.notFound, `no browser session ${id}`);
  if (rec.login) return fail(STATUS.conflict, `${id} is a Log in session; finish the login first`);
  if (rec.control !== "owner") return fail(STATUS.conflict, `the agent has control of ${id}; take over first`);
  const audit = (note: string | undefined, result: "ok" | "error", thumb: string | null = null) =>
    auditBrowser({ verb: "open", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: href, callerId: caller.id, by: caller.id, note, result, thumb });
  const r = await openPage(deps, ["--session", id, "open", href]);
  if (r.code !== 0) {
    audit(exitNote(r.code), "error");
    return fail(BAD_GATEWAY, `could not open the page in ${id}: ${redact(r.err || r.out || "no output")}`);
  }
  const url = hostPath(href);
  const now = deps.now();
  const updated = updateSession(id, (s) => {
    s.lastBeat = now;
    s.lastAction = "open";
    if (s.profile !== VIDEO_PROFILE) s.url = url;
  });
  audit(undefined, "ok", isNavigation("open", rec.url, url) ? await captureThumb(id, now, deps) : null);
  if (!updated) return fail(STATUS.notFound, `browser session ${id} was closed`);
  return Response.json({ session: view(updated) });
}
