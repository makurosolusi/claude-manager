import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import { deviceOf } from "./devices.store.ts";
import { hostErrorResponse, isObject, str } from "./managers.service.ts";
import { privateApproval } from "./privacy.state.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// /api/approvals* (PLAN/10 §12): pending approvals across managers, and one answer. The host decides "first answer wins"
// (409 already answered, 410 expired); no etag for the same reason as managers.api.ts.

const BASE = "/api/approvals";
const HISTORY = `${BASE}/history`;
const ID = /^\/api\/approvals\/([A-Za-z0-9_-]{1,64})$/;
const MANAGER_ID = /^\/api\/approvals\/([A-Za-z0-9_-]{1,64})\/manager$/;
const MANAGER_KEYS = ["decision", "reason", "risk"];
const DECISIONS = ["allow", "deny"] as const;
const ANSWER_KEYS = ["decision", "always", "message", "answers", "response", "payload"];

const trim = (p: string) => p.replace(/\/+$/, "") || "/";

export const isApprovalsPath = (p: string) => trim(p) === BASE || trim(p).startsWith(`${BASE}/`);
export const isApprovalsWriteRoute = (method: string, p: string) => method === "POST" && trim(p) !== HISTORY && (ID.test(trim(p)) || MANAGER_ID.test(trim(p)));

/** GET /api/approvals (pending) and /api/approvals/history. */
export async function routeApprovalsRead(_db: Database, url: URL): Promise<Response> {
  const path = trim(url.pathname);
  if (path !== BASE && path !== HISTORY) return Response.json({ error: `unknown endpoint ${path}` }, { status: 404 });
  try {
    const found = await hostCall<{ items: unknown[] }>({ verb: "approvals", args: path === HISTORY ? { history: true } : {} });
    return Response.json({ ...found, items: found.items.map(privateApproval) });
  } catch (err) {
    return hostErrorResponse(err, `GET ${path}`);
  }
}

/** `{ decision, always?, message?, answers?, response? }` (`always: true` with an allow remembers the rule); the optional fields may also come wrapped in `payload`. */
function answerArgs(body: unknown) {
  if (!isObject(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !ANSWER_KEYS.includes(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  if (body.payload !== undefined && !isObject(body.payload)) throw new CliError("payload: expected an object");
  const b = { ...(body.payload as Record<string, unknown> | undefined), ...body };
  const decision = b.decision as (typeof DECISIONS)[number];
  if (!DECISIONS.includes(decision)) throw new CliError(`decision: use one of ${DECISIONS.join(", ")}`);
  const message = b.message === undefined ? undefined : str(b, "message", true);
  const response = b.response === undefined ? undefined : str(b, "response", true);
  const answers = b.answers as Record<string, string> | undefined;
  if (answers !== undefined && (!isObject(answers) || Object.values(answers).some((v) => typeof v !== "string"))) throw new CliError("answers: expected an object of strings");
  if (b.always !== undefined && b.always !== true) throw new CliError("always: expected true");
  return { decision, message, answers, response, ...(b.always === true ? { always: true } : {}) };
}

/** Who answered, for the audit line: "loopback" or the paired device id. */
const answeredBy = (req: Request) => (requestInfo(req).loopback ? "loopback" : (deviceOf(req)?.id ?? "unknown"));

/** POST /api/approvals/:id → host `approval.answer`. */
export async function routeApprovalsWrite(req: Request, _db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isApprovalsWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const asManager = MANAGER_ID.exec(trim(pathname));
  if (asManager) return answerAsManager(req, asManager[1]!, checked.body, pathname);
  const approvalId = ID.exec(trim(pathname))![1]!;
  try {
    const args = { approvalId, ...answerArgs(checked.body), by: answeredBy(req) };
    return Response.json(privateApproval(await hostCall({ verb: "approval.answer", args })));
  } catch (err) {
    return hostErrorResponse(err, `POST ${trim(pathname)}`);
  }
}

/**
 * POST /api/approvals/:id/manager → host `approval.manager`. Not the owner's route: it takes the manager id from the caller
 * (the env of the CLI or MCP session, never the body) and refuses a request with no manager session, so the owner's click path
 * cannot be used to answer as a manager or the other way round. The host checks the rest.
 */
async function answerAsManager(req: Request, approvalId: string, body: unknown, pathname: string): Promise<Response> {
  const caller = callerOfRequest(req);
  try {
    if (!caller?.agent || !caller.id) throw new CliError("Only a manager session answers here (CLAUDE_MANAGER_HOST_SESSION unset); the owner answers with POST /api/approvals/:id", 1, "conflict");
    if (!isObject(body)) throw new CliError("body must be a JSON object");
    const unknown = Object.keys(body).find((k) => !MANAGER_KEYS.includes(k));
    if (unknown) throw new CliError(`unknown field "${unknown}"`);
    const args = { managerId: caller.id, approvalId, decision: body.decision as "allow" | "deny", reason: String(body.reason ?? ""), ...(body.risk === undefined ? {} : { risk: body.risk as "low" }) };
    return Response.json(privateApproval(await hostCall({ verb: "approval.manager", args })));
  } catch (err) {
    return hostErrorResponse(err, `POST ${trim(pathname)}`);
  }
}
