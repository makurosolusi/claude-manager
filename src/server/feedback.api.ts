import { CliError, REASON_STATUS } from "../cli.error.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { feedbackView, run, type Route } from "./feedback.api.run.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { ownerPlace } from "./telegram.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Feedback. Every route is the owner's alone: an agent caller gets 409, and only this computer or the owner's
// own ssh tunnel may use it. No answer carries a token except Generate and Apply's new device line, shown once; a pasted
// token is cut out of any error before it is answered. An error with a cause code answers {error, code}.
//   GET    /api/feedback                 FeedbackView (url, device/admin set, isNode, queue, delivered, remotes with role)
//   PUT    /api/feedback/token           { which: device|admin, token } -> { saved }
//   DELETE /api/feedback/token?which=…   -> { removed }
//   POST   /api/feedback/test            { which: url|device|admin, url?, token? } -> TestResult (url = live /health)
//   POST   /api/feedback/send            -> SendNowResult;  POST /api/feedback/notice/seen -> { ok }
//   POST   /api/feedback/generate        { replace? } -> GeneratedTokens;  POST /api/feedback/remotes/apply -> { results, line }
//   POST   /api/feedback/remotes/url     -> { results }: every remote gets this computer's feedbackUrl (this computer only, not a tunnel)
//   PUT    /api/feedback/role            { node, role: admin|reporter } -> { node, role, results, line } (admin: 409 not-admin without the admin token here)
//   POST   /api/feedback/enroll          {} -> { enrolled, sent, queue } for this computer; { node } -> { results, line }
//                                        (409 not-admin; 409 enroll-unsupported when the server predates enrollment)

export const FEEDBACK_PATH = "/api/feedback";
/** Seconds the server waits on a quiet /api/feedback request: Apply runs one ssh call per remote (30 s each, in parallel), Test up to 10 s. */
export const FEEDBACK_IDLE_S = 90;
const FORBIDDEN = 403;
const ROUTES: Record<string, Route[]> = {
  [`${FEEDBACK_PATH}/token`]: ["PUT token", "DELETE token"], [`${FEEDBACK_PATH}/test`]: ["POST test"], [`${FEEDBACK_PATH}/send`]: ["POST send"],
  [`${FEEDBACK_PATH}/notice/seen`]: ["POST seen"], [`${FEEDBACK_PATH}/generate`]: ["POST generate"], [`${FEEDBACK_PATH}/remotes/apply`]: ["POST apply"],
  [`${FEEDBACK_PATH}/remotes/url`]: ["POST url"], [`${FEEDBACK_PATH}/role`]: ["PUT role"], [`${FEEDBACK_PATH}/enroll`]: ["POST enroll"],
};
const routeOf = (method: string, p: string): Route | undefined => ROUTES[trim(p)]?.find((r) => r.startsWith(`${method} `));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const AGENT = "Only the owner can do this: read or change the feedback tokens. Ask them.";
const localOnly = () => Response.json({ error: "Set up feedback on the computer that runs claude-manager (or through your own ssh tunnel)", code: "local-only" }, { status: FORBIDDEN });
const noStore = { headers: { "Cache-Control": "no-store" } };

/** An error as HTTP, with the pasted token (if any) cut out of its text; a CliError with a code answers {error, code}. */
function failure(err: unknown, what: string, secret: unknown): Response {
  const usable = typeof secret === "string" && secret.trim().length >= 4;
  const scrub = (m: string) => (usable ? m.replaceAll(secret, "[token]").replaceAll(secret.trim(), "[token]") : m);
  if (err instanceof CliError && err.code) return Response.json({ error: scrub(err.message), code: err.code }, { status: REASON_STATUS[err.reason] });
  if (!usable) return errorResponse(err, what);
  const clean = err instanceof CliError ? new CliError(scrub(err.message), err.exitCode, err.reason, err.code) : new Error(scrub((err as Error).message ?? String(err)));
  return errorResponse(clean, what);
}

export const feedbackModule: ApiModule = {
  matches: (p) => trim(p) === FEEDBACK_PATH || ROUTES[trim(p)] !== undefined,
  isWrite: (method, p) => routeOf(method, p) !== undefined,
  async read(_db, url, req, session, port) {
    if (trim(url.pathname) !== FEEDBACK_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
    const denied = checkRead(req, session);
    if (denied) return denied;
    if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT);
    if (port === undefined || !ownerPlace(req!, port)) return localOnly();
    try {
      return Response.json(await feedbackView(), noStore);
    } catch (err) {
      return errorResponse(err, `GET ${FEEDBACK_PATH}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const route = routeOf(req.method, pathname);
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined });
    if (!checked.ok) return checked.res;
    const body = checked.body ?? {};
    try {
      ownerOnly(callerOfRequest(req), "read or change the feedback tokens");
      if (!ownerPlace(req, port)) return localOnly();
      // The remotes are this computer's: a dashboard reached through a tunnel would reach its own remotes, not these.
      if (route === "POST url" && !isLocal(req, new URL(req.url), port)) return localOnly();
      if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
      return await run(route!, new URL(req.url), body);
    } catch (err) {
      return failure(err, `${req.method} ${trim(pathname)}`, isObject(body) ? body.token : undefined);
    }
  },
};
