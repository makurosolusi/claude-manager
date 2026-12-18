import { readSessions } from "../browser/browser.registry.ts";
import { HISTORY_OUTCOMES, listHistory, sessionTimeline, THUMB_NAME_RE, thumbPath, type HistoryFilter, type HistoryOutcome } from "../browser/browser.history.ts";
import { LEDGER_PAGE_DEFAULT, LEDGER_PAGE_MAX } from "../browser/browser.ledger.ts";
import { isHistoryName } from "../browser/browser.paths.ts";
import { callerOfRequest } from "./access.guard.ts";
import { filterOf, intOf, NAME_RE } from "./browser.ledger.api.ts";
import { fail, STATUS } from "./policy.api.ts";
import { checkRead, type WriteSession } from "./write.guard.ts";

// The History tab's reads (owner's page; the ledger itself is browser.ledger.api.ts):
//   GET /api/browser/history                            -> { sessions: (HistorySession & { live })[], total, limit, offset }  filters agent, profile, from, to, by=id,id, outcome=done|failed|stopped|open
//   GET /api/browser/history/:id                        -> { id, live, rows }  the session's timeline, oldest first; a row's `thumb` names its picture
//   GET /api/browser/history/:id/thumbs/:name           -> image/jpeg (not for agents: it is a picture of what the owner's page showed)

export const HISTORY_PATH = "/api/browser/history";
const ROUTE_RE = /^\/api\/browser\/history\/([^/]+)(?:\/thumbs\/([^/]+))?$/;
const FORBIDDEN = 403;
export const isHistoryRead = (p: string) => p === HISTORY_PATH || ROUTE_RE.test(p);
/** Most manager ids one `by` filter takes (a project's managers); more is a 400. */
export const BY_MAX = 50;

/** The ledger filter plus `by=id,id` (any of these managers; the Project filter sends its managers) and `outcome`; the 400 text for the first bad value. */
export function historyFilterOf(q: URLSearchParams): HistoryFilter | string {
  const f: HistoryFilter | string = filterOf(q);
  if (typeof f === "string") return f;
  const by = (q.get("by") ?? "").split(",").filter(Boolean);
  if (by.length > BY_MAX) return `by: up to ${BY_MAX} manager ids`;
  if (by.some((id) => !NAME_RE.test(id))) return "by: comma-separated manager ids (letters, digits and - _ . : only, up to 64 each)";
  const outcome = q.get("outcome") || undefined;
  if (outcome !== undefined && !HISTORY_OUTCOMES.includes(outcome as HistoryOutcome)) return `outcome: one of ${HISTORY_OUTCOMES.join(", ")}`;
  return { ...f, ...(by.length ? { by } : {}), ...(outcome ? { outcome: outcome as HistoryOutcome } : {}) };
}

/** The answer to one History read. */
export async function historyResponse(path: string, url: URL, req?: Request, session?: WriteSession): Promise<Response> {
  const live = new Set(readSessions().map((s) => s.id));
  if (path === HISTORY_PATH) {
    const f = historyFilterOf(url.searchParams);
    if (typeof f === "string") return fail(STATUS.badRequest, f);
    const limit = intOf(url.searchParams.get("limit"), LEDGER_PAGE_DEFAULT);
    const offset = intOf(url.searchParams.get("offset"), 0);
    if (limit === null || offset === null) return fail(STATUS.badRequest, "limit and offset: whole numbers");
    const size = Math.min(Math.max(1, limit), LEDGER_PAGE_MAX);
    const page = await listHistory(f, size, offset, live);
    return Response.json({ sessions: page.sessions.map((s) => ({ ...s, live: live.has(s.id) })), total: page.total, limit: size, offset });
  }
  const [, id = "", thumb] = ROUTE_RE.exec(path) ?? [];
  if (!isHistoryName(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  if (thumb === undefined) return Response.json({ id, live: live.has(id), rows: await sessionTimeline(id) });
  // A picture of the page: owner only, with the dashboard token and the same origin, like the downloads route.
  if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner's page reads browser thumbnails.");
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (!THUMB_NAME_RE.test(thumb)) return fail(STATUS.badRequest, "name: expected <time>.jpg");
  const file = Bun.file(thumbPath(id, thumb));
  if (!(await file.exists())) return fail(STATUS.notFound, `no thumbnail ${thumb} in ${id}`);
  return new Response(file, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
}
