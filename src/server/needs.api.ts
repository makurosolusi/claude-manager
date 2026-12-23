import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { NeedsVerbs, NeedsView } from "../needs/needs.types.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { isPrivacy, maskDeep, maskPaths } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/needs: the one list of what waits on the owner, and what he does with it. The owner's page and paired devices only: an agent is
// refused, and who acts is read from the request, never from the body. An answer here is no order and no permission (questions.host.ts).
//   GET  /api/needs           NeedsView
//   POST /api/needs/answer    { answers: [{ id, answer }] }          409 when all were settled before
//   POST /api/needs/undo      { ids }                                409 once the manager has the answer
//   POST /api/needs/snooze    { keys, until: "tonight" | "tomorrow" | "dismiss" | null }
//   POST /api/needs/finish    { ids } or { batch, undo: true }
//   POST /api/needs/ask       { key, text, to? }                     409 while one is answered, or no chat can take it

const BASE = "/api/needs";
type Action = "answer" | "undo" | "snooze" | "finish" | "ask";
const ACTIONS: Record<Action, { verb: "questions.answer" | "questions.undo" | "needs.snooze" | "tasks.finish" | "needs.ask"; keys: readonly string[] }> = {
  ask: { verb: "needs.ask", keys: ["key", "text", "to"] },
  answer: { verb: "questions.answer", keys: ["answers"] },
  undo: { verb: "questions.undo", keys: ["ids"] },
  snooze: { verb: "needs.snooze", keys: ["keys", "until"] },
  finish: { verb: "tasks.finish", keys: ["ids", "batch", "undo"] },
};
const FORBIDDEN = 403;

/** Sends one verb to the host; injectable so tests need no socket. */
export type NeedsCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
const defaultCall: NeedsCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const actionOf = (p: string): Action | undefined => (Object.keys(ACTIONS) as Action[]).find((a) => clean(p) === `${BASE}/${a}`);
const refuse = (error: string) => Response.json({ error }, { status: FORBIDDEN });
const refuseAgent = (req: Request | undefined): Response | null => (req && callerOfRequest(req)?.agent ? refuse("An agent may not read or answer what waits on the owner: ask the owner") : null);

/** `owner:<loopback|device id>`; null for a request that is neither. */
function ownerOf(req: Request): string | null {
  const id = requestInfo(req).loopback ? "loopback" : deviceOf(req)?.id;
  return id ? `owner:${id}` : null;
}

function bodyOf(body: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!isObject(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !keys.includes(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  return body;
}

export function makeNeedsModule(call: NeedsCaller): ApiModule {
  /** In privacy mode the page shows options with their paths masked, and sends one back as it saw it: the manager gets the real words. */
  async function unmasked(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isPrivacy() || !Array.isArray(body.answers)) return body;
    const { items } = (await call({ verb: "needs.list", args: {} })) as NeedsView;
    return { ...body, answers: (body.answers as NeedsVerbs["questions.answer"]["args"]["answers"]).map((a) => {
      const q = items.find((i) => i.key === `question:${a?.id}`);
      const real = [...(q?.options ?? []), q?.recommend ?? ""].find((o) => o && maskPaths(o) === a.answer);
      return real ? { ...a, answer: real } : a;
    }) };
  }

  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && actionOf(p) !== undefined,
    async read(_db, url, req) {
      const denied = refuseAgent(req);
      if (denied) return denied;
      if (clean(url.pathname) !== BASE) return Response.json({ error: `unknown endpoint ${clean(url.pathname)}` }, { status: 404 });
      return call({ verb: "needs.list", args: {} }).then((r) => Response.json(maskDeep(r)), (err: unknown) => hostErrorResponse(err, `GET ${BASE}`));
    },
    async write(req, _db, pathname, session, port) {
      const action = actionOf(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: action !== undefined });
      if (!checked.ok) return checked.res;
      const denied = refuseAgent(req);
      if (denied) return denied;
      const by = ownerOf(req);
      if (!by) return refuse("Pair this device first");
      const { verb, keys } = ACTIONS[action!];
      try {
        const body = bodyOf(checked.body, keys);
        return Response.json(maskDeep(await call({ verb, args: { ...(action === "answer" ? await unmasked(body) : body), by } })));
      } catch (err) {
        return hostErrorResponse(err, `POST ${clean(pathname)}`);
      }
    },
  };
}

export const needsModule: ApiModule = makeNeedsModule(defaultCall);
