import type { Database } from "bun:sqlite";
import { loadConfigSync } from "../config/config.store.ts";
import { usedNames } from "../db/tools.repository.ts";
import { ID_RE } from "../toolbox/store.paths.ts";
import { toolRows } from "../tools/tools.list.ts";
import { toolboxDetail, toolboxRows } from "../tools/tools.toolbox.ts";
import { toolKey } from "../tools/tools.types.ts";
import { loadSeenNames, saveSeenNames } from "../tools/tools.seen.store.ts";
import { toolCalls, toolUse } from "../tools/tools.use.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS } from "./policy.api.ts";
import { maskDeep } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/tools: every tool (ToolRow[]). GET /api/tools/use: real use (ToolUseReply). GET /api/tools/recent?name=: ToolCall[].
// GET /api/tools/toolbox?id=: one tool the agents made (ToolboxDetail), read only.
// PUT /api/tools/seen: the owner has seen today's tools, so none of them is "new" any more; an agent is refused.

const BASE = "/api/tools";
const SEEN_PATH = `${BASE}/seen`;
const NO_STORE = { "Cache-Control": "no-store" };
const SEEN_MAX_BYTES = 1024;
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
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true, maxBytes: SEEN_MAX_BYTES });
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

export const toolsModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: (method, p) => method === "PUT" && clean(p) === SEEN_PATH,
  read: (db, url) => {
    const path = clean(url.pathname);
    if (path === "/api/tools") return rows(db).then((list) => json(maskDeep(list)));
    if (path === "/api/tools/use") return json(toolUse(db, loadConfigSync()));
    if (path === "/api/tools/recent") return recent(db, url);
    if (path === "/api/tools/toolbox") return toolbox(db, url);
    return undefined;
  },
  write: (req, db, pathname, session, port) => (clean(pathname) === SEEN_PATH ? markSeen(req, db, session, port) : Promise.resolve(fail(STATUS.notFound, "not found"))),
};
