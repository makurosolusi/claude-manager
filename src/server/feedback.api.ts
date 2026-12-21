import { CliError } from "../cli.error.ts";
import { localView } from "../feedback/feedback.status.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { actedBy } from "./devices.store.ts";
import { run, type Route } from "./feedback.api.run.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { ownerPlace } from "./telegram.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Feedback. Every route is the owner's alone: an agent caller gets 409, and only this computer or the owner's
// own ssh tunnel may use it. The one optional token (the reader token) never leaves this process: the inbox routes proxy
// to the feedback server and answer items only; a pasted token is cut out of any error before it is answered.
//   GET    /api/feedback                 FeedbackView (url, reader set/via, isNode, projects, queue, delivered)
//   PUT    /api/feedback/token           { which?: reader, token } -> { saved }
//   DELETE /api/feedback/token           -> { removed }
//   POST   /api/feedback/test            { which: url|reader, url?, token? } -> TestResult (url = live /health)
//   POST   /api/feedback/send            -> SendNowResult
//   GET    /api/feedback/inbox?status=   -> { items: InboxRow[] } of this computer's projects (place, asked, task);  POST /api/feedback/inbox { id, action: take|release|resolve, note? }
//   GET    /api/feedback/inbox/item?id=N -> InboxDetail (body, occurrences, comments)
//   POST   /api/feedback/ask { id }      -> { managerId, managerName, uuid }, or 409 { code: "no-manager", folder }
//   POST   /api/feedback/remotes/url     -> { results }: every remote gets this computer's feedbackUrl (this computer only, not a tunnel)

export const FEEDBACK_PATH = "/api/feedback";
/** Seconds the server waits on a quiet /api/feedback request: the remotes' address call runs one ssh call per remote (30 s each, in parallel), Test and the inbox up to 10 s. */
export const FEEDBACK_IDLE_S = 90;
const FORBIDDEN = 403;
const INBOX_PATH = `${FEEDBACK_PATH}/inbox`;
const ITEM_PATH = `${INBOX_PATH}/item`;
const ROUTES: Record<string, Route[]> = {
  [`${FEEDBACK_PATH}/token`]: ["PUT token", "DELETE token"], [`${FEEDBACK_PATH}/test`]: ["POST test"], [`${FEEDBACK_PATH}/send`]: ["POST send"],
  [`${FEEDBACK_PATH}/remotes/url`]: ["POST url"], [INBOX_PATH]: ["GET inbox", "POST inbox"],
  [ITEM_PATH]: ["GET item"], [`${FEEDBACK_PATH}/ask`]: ["POST ask"],
};
const routeOf = (method: string, p: string): Route | undefined => ROUTES[trim(p)]?.find((r) => r.startsWith(`${method} `));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const AGENT = "Only the owner can do this: read or change the feedback token or work the inbox. Ask them.";
const localOnly = () => Response.json({ error: "Set up feedback on the computer that runs claude-manager (or through your own ssh tunnel)", code: "local-only" }, { status: FORBIDDEN });
const noStore = { headers: { "Cache-Control": "no-store" } };

/** The full page view of this machine. */
export const feedbackView = localView;

/** An error as HTTP, with the pasted token (if any) cut out of its text. */
function failure(err: unknown, what: string, secret: unknown): Response {
  if (typeof secret !== "string" || secret.trim().length < 4) return errorResponse(err, what);
  const scrub = (m: string) => m.replaceAll(secret, "[token]").replaceAll(secret.trim(), "[token]");
  const clean = err instanceof CliError ? new CliError(scrub(err.message), err.exitCode, err.reason, err.code) : new Error(scrub((err as Error).message ?? String(err)));
  return errorResponse(clean, what);
}

export const feedbackModule: ApiModule = {
  matches: (p) => trim(p) === FEEDBACK_PATH || ROUTES[trim(p)] !== undefined,
  isWrite: (method, p) => method !== "GET" && routeOf(method, p) !== undefined,
  async read(_db, url, req, session, port) {
    const path = trim(url.pathname);
    if (path !== FEEDBACK_PATH && path !== INBOX_PATH && path !== ITEM_PATH) return fail(STATUS.notFound, `unknown endpoint ${path}`);
    const denied = checkRead(req, session);
    if (denied) return denied;
    if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT);
    if (port === undefined || !ownerPlace(req!, port)) return localOnly();
    try {
      return path === INBOX_PATH ? await run("GET inbox", url, {}) : path === ITEM_PATH ? await run("GET item", url, {}) : Response.json(await feedbackView(), noStore);
    } catch (err) {
      return errorResponse(err, `GET ${path}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const route = routeOf(req.method, pathname);
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined });
    if (!checked.ok) return checked.res;
    const body = checked.body ?? {};
    try {
      ownerOnly(callerOfRequest(req), "read or change the feedback token or work the inbox");
      if (!ownerPlace(req, port)) return localOnly();
      // The remotes are this computer's: a dashboard reached through a tunnel would reach its own remotes, not these.
      if (route === "POST url" && !isLocal(req, new URL(req.url), port)) return localOnly();
      if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
      return await run(route!, new URL(req.url), body, actedBy(req));
    } catch (err) {
      return failure(err, `${req.method} ${trim(pathname)}`, isObject(body) ? body.token : undefined);
    }
  },
};
