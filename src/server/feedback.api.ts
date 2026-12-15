import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { isLoopbackUrl } from "../feedback/feedback.config.ts";
import { applyToRemotes, remoteTokens, urlToRemotes } from "../feedback/feedback.remotes.ts";
import { localView, markDeliveredSeen, sendNow, testFeedback } from "../feedback/feedback.status.ts";
import { clearToken, generateTokens, saveToken, type TokenWhich } from "../feedback/feedback.tokens.ts";
import type { FeedbackView, TestWhich } from "../feedback/feedback.view.types.ts";
import { allNodes } from "../nodes/nodes.service.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { nodesApiDeps } from "./nodes.read.api.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { ownerPlace } from "./telegram.api.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Feedback. Every route is the owner's alone: an agent caller gets 409, and only this computer or the owner's
// own ssh tunnel may use it. No answer carries a token except Generate and Apply's new device line, shown once; a pasted
// token is cut out of any error before it is answered.
//   GET    /api/feedback                 FeedbackView (url, device/admin set + admin.relevant, queue, delivered, remotes)
//   PUT    /api/feedback/token           { which: device|admin, token } -> { saved }
//   DELETE /api/feedback/token?which=…   -> { removed }
//   POST   /api/feedback/test            { which: url|device|admin, url?, token? } -> TestResult (url = live /health)
//   POST   /api/feedback/send            -> SendNowResult;  POST /api/feedback/notice/seen -> { ok }
//   POST   /api/feedback/generate        { replace? } -> GeneratedTokens;  POST /api/feedback/remotes/apply -> { results, line }
//   POST   /api/feedback/remotes/url     -> { results }: every remote gets this computer's feedbackUrl (this computer only, not a tunnel)

export const FEEDBACK_PATH = "/api/feedback";
/** Seconds the server waits on a quiet /api/feedback request: Apply runs one ssh call per remote (30 s each, in parallel), Test up to 10 s. */
export const FEEDBACK_IDLE_S = 90;
const FORBIDDEN = 403;
type Route = "PUT token" | "DELETE token" | "POST test" | "POST send" | "POST seen" | "POST generate" | "POST apply" | "POST url";
const ROUTES: Record<string, Route[]> = {
  [`${FEEDBACK_PATH}/token`]: ["PUT token", "DELETE token"], [`${FEEDBACK_PATH}/test`]: ["POST test"], [`${FEEDBACK_PATH}/send`]: ["POST send"],
  [`${FEEDBACK_PATH}/notice/seen`]: ["POST seen"], [`${FEEDBACK_PATH}/generate`]: ["POST generate"], [`${FEEDBACK_PATH}/remotes/apply`]: ["POST apply"],
  [`${FEEDBACK_PATH}/remotes/url`]: ["POST url"],
};
const routeOf = (method: string, p: string): Route | undefined => ROUTES[trim(p)]?.find((r) => r.startsWith(`${method} `));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const TOKEN_KINDS: readonly string[] = ["device", "admin"];
const TEST_KINDS: readonly string[] = ["url", "device", "admin"];
const AGENT = "Only the owner can do this: read or change the feedback tokens. Ask them.";
const localOnly = () => Response.json({ error: "Set up feedback on the computer that runs claude-manager (or through your own ssh tunnel)", code: "local-only" }, { status: FORBIDDEN });
const noStore = { headers: { "Cache-Control": "no-store" } };
const LOOPBACK_REFUSED = "This computer's feedback server is a localhost address; on a remote it would point at the remote itself. Save a public https address first.";

/** Runs `fn` with nodes.db, or null when this machine never registered a node. */
async function withNodes<T>(fn: (db: Database | null) => Promise<T>): Promise<T> {
  const db = nodesApiDeps.openDb(false);
  try {
    return await fn(db);
  } finally {
    db?.close();
  }
}

/** This computer's device name: its node name when it is a node, else its host name. */
const selfName = (): string => readRole()?.nodeName ?? hostname();

/** The full page view: this machine plus which remotes have a token in the device map. */
export async function feedbackView(): Promise<FeedbackView> {
  const [local, remotes] = await Promise.all([localView(), withNodes(remoteTokens)]);
  return { ...local, remotes };
}

async function run(route: Route, url: URL, body: Record<string, unknown>): Promise<Response> {
  switch (route) {
    case "PUT token": {
      if (!TOKEN_KINDS.includes(body.which as string)) return fail(STATUS.badRequest, "which: use device or admin");
      if (typeof body.token !== "string") return fail(STATUS.badRequest, "token: required");
      await saveToken(body.which as TokenWhich, body.token);
      return Response.json({ saved: true });
    }
    case "DELETE token": {
      const which = url.searchParams.get("which") ?? "";
      if (!TOKEN_KINDS.includes(which)) return fail(STATUS.badRequest, "which: use ?which=device or ?which=admin");
      return Response.json({ removed: await clearToken(which as TokenWhich) });
    }
    case "POST test": {
      if (!TEST_KINDS.includes(body.which as string)) return fail(STATUS.badRequest, "which: use url, device or admin");
      if ((body.url !== undefined && typeof body.url !== "string") || (body.token !== undefined && typeof body.token !== "string")) return fail(STATUS.badRequest, "url and token must be text");
      return Response.json(await testFeedback(body.which as TestWhich, { url: body.url as string | undefined, token: body.token as string | undefined }), noStore);
    }
    case "POST send": return Response.json(await sendNow());
    case "POST seen": return markDeliveredSeen(), Response.json({ ok: true });
    case "POST generate": {
      if (body.replace !== undefined && typeof body.replace !== "boolean") return fail(STATUS.badRequest, "replace: expected true or false");
      const remotes = await withNodes(async (db) => (db ? allNodes(db).map((n) => n.name) : []));
      return Response.json(await generateTokens({ self: selfName(), remotes, replace: body.replace === true }), noStore);
    }
    case "POST apply": return Response.json(await withNodes(async (db) => (db ? applyToRemotes({ db, ssh: nodesApiDeps.runSsh }, selfName()) : { results: [], line: null })), noStore);
    case "POST url": {
      const value = (await loadConfig()).feedbackUrl ?? null; // none saved: the remotes go back to the built-in default too
      if (value !== null && isLoopbackUrl(value)) return Response.json({ error: LOOPBACK_REFUSED, code: "loopback-url" }, { status: STATUS.badRequest });
      return Response.json({ results: await withNodes(async (db) => (db ? urlToRemotes({ db, ssh: nodesApiDeps.runSsh }, value) : [])) }, noStore);
    }
  }
}

/** An error as HTTP, with the pasted token (if any) cut out of its text. */
function failure(err: unknown, what: string, secret: unknown): Response {
  if (typeof secret !== "string" || secret.trim().length < 4) return errorResponse(err, what);
  const scrub = (m: string) => m.replaceAll(secret, "[token]").replaceAll(secret.trim(), "[token]");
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
