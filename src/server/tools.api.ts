import type { Database } from "bun:sqlite";
import { loadConfigSync } from "../config/config.store.ts";
import { usedNames } from "../db/tools.repository.ts";
import { hostCall } from "../host/host.client.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { ID_RE } from "../toolbox/store.paths.ts";
import type { ToolsVerbs } from "../toolbox/toolbox.host.types.ts";
import { toolRows } from "../tools/tools.list.ts";
import { toolboxDetail, toolboxRows } from "../tools/tools.toolbox.ts";
import { toolKey, type ToolboxAct } from "../tools/tools.types.ts";
import { loadSeenNames, saveSeenNames } from "../tools/tools.seen.store.ts";
import { toolCalls, toolUse } from "../tools/tools.use.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS } from "./policy.api.ts";
import { maskDeep } from "./privacy.state.ts";
import { hostFailure, OWNER_PAGE } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/tools: every tool (ToolRow[]). GET /api/tools/use: real use (ToolUseReply). GET /api/tools/recent?name=: ToolCall[].
// GET /api/tools/toolbox?id=: one tool the agents made (ToolboxDetail), read only.
// PUT /api/tools/seen: the owner has seen today's tools, so none of them is "new" any more; an agent is refused.
// POST /api/tools/toolbox/act (ToolboxAct): the owner archives or restores a tool the agents made, or decides whether every project may
// use it (ToolboxActReply); an agent is refused.

const BASE = "/api/tools";
const SEEN_PATH = `${BASE}/seen`;
const ACT_PATH = `${BASE}/toolbox/act`;
const NO_STORE = { "Cache-Control": "no-store" };
const SMALL_BODY_BYTES = 1024;
const MAX_NAME = 200;
const FORBIDDEN = 403;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const json = (body: unknown) => Response.json(body, { headers: NO_STORE });

async function rows(db: Database) {
  const config = loadConfigSync();
  const seen = loadSeenNames();
  return [...(await toolRows(config, usedNames(db), seen)), ...toolboxRows(db, config, seen)];
}

function toolbox(db: Database, url: URL): Response {
  const id = url.searchParams.get("id") ?? "";
  if (!ID_RE.test(id)) return fail(STATUS.badRequest, "id must be a toolbox tool id: 2 to 40 of a-z, 0-9 and \"-\"");
  const detail = toolboxDetail(db, loadConfigSync(), id);
  return detail ? json(maskDeep(detail)) : fail(STATUS.notFound, `no toolbox tool ${id}`);
}

function recent(db: Database, url: URL): Response {
  const name = url.searchParams.get("name");
  if (!name || name.length > MAX_NAME) return fail(STATUS.badRequest, `name must be a tool name of 1 to ${MAX_NAME} characters`);
  return json(toolCalls(db, loadConfigSync(), name));
}

async function markSeen(req: Request, db: Database, session: Parameters<ApiModule["write"]>[3], port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true, maxBytes: SMALL_BODY_BYTES });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner marks the tools as seen; an agent may not change it");
  try {
    const names = (await rows(db)).map(toolKey);
    saveSeenNames(names);
    return json({ ok: true, seen: names.length });
  } catch (err) {
    console.error(`tools: PUT ${SEEN_PATH}: ${(err as Error).message}`);
    return fail(STATUS.internal, `PUT ${SEEN_PATH}: ${(err as Error).message}`);
  }
}

/** The one host verb this module calls; injectable so tests need no socket. */
export type ToolsHostCaller = (req: { verb: "tools.owner"; args: ToolsVerbs["tools.owner"]["args"] }) => Promise<unknown>;

const SHA256_RE = /^[0-9a-f]{64}$/;

function actOf(body: unknown): ToolboxAct | null {
  if (typeof body !== "object" || body === null) return null;
  const { action, id, version, sha256 } = body as Record<string, unknown>;
  if (typeof id !== "string" || !ID_RE.test(id)) return null;
  if (action === "archive" || action === "restore" || action === "withdraw") return { action, id };
  if (action !== "approve" && action !== "refuse" && action !== "unanswer") return null;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
  return typeof sha256 === "string" && SHA256_RE.test(sha256) ? { action, id, version, sha256 } : null;
}

async function act(req: Request, session: Parameters<ApiModule["write"]>[3], port: number, call: ToolsHostCaller, readKey: () => Promise<string | null>): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST", maxBytes: SMALL_BODY_BYTES });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner changes a tool; an agent may not");
  const asked = actOf(checked.body);
  if (!asked) return fail(STATUS.badRequest, `body must be {"action": "archive", "restore", "withdraw", "approve", "refuse" or "unanswer", "id": a toolbox tool id}, the last three with "version" and "sha256"`);
  let key: string | null = null;
  try {
    key = await readKey();
    const reply = (await call({ verb: "tools.owner", args: { ...asked, by: OWNER_PAGE.by, ...(key ? { key } : {}) } })) as Partial<{ ok: unknown; refused: unknown }> | null;
    if (typeof reply?.refused === "string") return json(maskDeep({ refused: reply.refused }));
    if (reply?.ok !== true) throw new Error(`${asked.action} ${asked.id}: the host gave no clear answer`);
    return json({ ok: true });
  } catch (err) {
    return hostFailure(err, `POST ${ACT_PATH}`, key ?? undefined);
  }
}

/** The module, with the host caller and the dashboard key injectable for tests. */
export const makeToolsModule = (call: ToolsHostCaller, readKey: () => Promise<string | null> = readDashboardKey): ApiModule => ({
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => (method === "PUT" && clean(p) === SEEN_PATH) || (method === "POST" && clean(p) === ACT_PATH),
  read: (db, url) => {
    const path = clean(url.pathname);
    if (path === "/api/tools") return rows(db).then((list) => json(maskDeep(list)));
    if (path === "/api/tools/use") return json(toolUse(db, loadConfigSync()));
    if (path === "/api/tools/recent") return recent(db, url);
    if (path === "/api/tools/toolbox") return toolbox(db, url);
    return undefined;
  },
  write: async (req, db, pathname, session, port) => {
    const path = clean(pathname);
    if (path === SEEN_PATH) return markSeen(req, db, session, port);
    return path === ACT_PATH ? act(req, session, port, call, readKey) : fail(STATUS.notFound, "not found");
  },
});

export const toolsModule: ApiModule = makeToolsModule((req) => hostCall(req));
