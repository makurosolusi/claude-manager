import type { Database } from "bun:sqlite";
import { loadConfigSync } from "../config/config.store.ts";
import { usedNames } from "../db/tools.repository.ts";
import { toolRows } from "../tools/tools.list.ts";
import { loadSeenNames, saveSeenNames } from "../tools/tools.seen.store.ts";
import { toolCalls, toolUse } from "../tools/tools.use.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS } from "./policy.api.ts";
import { maskDeep } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/tools: every tool (ToolRow[]). GET /api/tools/use: real use (ToolUseReply). GET /api/tools/recent?name=: ToolCall[].
// PUT /api/tools/seen: the owner has seen today's tools, so none of them is "new" any more; an agent is refused.

const BASE = "/api/tools";
const SEEN_PATH = `${BASE}/seen`;
const NO_STORE = { "Cache-Control": "no-store" };
const SEEN_MAX_BYTES = 1024;
const MAX_NAME = 200;
const FORBIDDEN = 403;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const json = (body: unknown) => Response.json(body, { headers: NO_STORE });

const rows = async (db: Database) => toolRows(loadConfigSync(), usedNames(db), loadSeenNames());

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
    const names = (await rows(db)).map((r) => r.name);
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
    return undefined;
  },
  write: (req, db, pathname, session, port) => (clean(pathname) === SEEN_PATH ? markSeen(req, db, session, port) : Promise.resolve(fail(STATUS.notFound, "not found"))),
};
