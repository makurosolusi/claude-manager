import type { Database } from "bun:sqlite";
import type { ApiModule } from "./api.routes.ts";
import { requestInfo } from "./access.guard.ts";
import { MAX_COLS, MAX_ROWS } from "./managers.term.ts";
import { rootParam } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { makeAgentRoutes, type AgentDeps } from "./workspace.shells.agent.api.ts";
import { shells, type ShellRegistry } from "./workspace.shells.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

export { createShellFrames, type ShellFramesOptions } from "./workspace.shells.frames.ts";

// /api/workspace/shells (REST); the socket frames are in workspace.shells.frames.ts (phase 4 decisions 4-6).
// Loopback only while phone development is on hold; a read-only dashboard is refused (403); Windows has no PTY (501).

export const SHELLS_PATH = "/api/workspace/shells";
/** Code of a refused close: a command runs in the terminal (`command`, "" when it has no name to show). */
const SHELL_RUNNING = "running";
const HTTP = { created: 201, badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, unsupported: 501 } as const;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const isSize = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;
const unsupported = () => (process.platform === "win32" ? fail(HTTP.unsupported, "web shells are not available on Windows", { code: "unsupported" }) : undefined);
const notLoopback = (req: Request) => (requestInfo(req).loopback ? undefined : fail(HTTP.forbidden, "web shells are only available from this computer"));
const optStr = (v: unknown, name: string) => {
  if (v !== undefined && typeof v !== "string") throw new TypeError(`${name}: expected a string`);
  return v as string | undefined;
};

/** The REST module over `registry` (the dashboard's own by default). */
export function makeShellsModule(registry: ShellRegistry = shells, agentDeps?: AgentDeps): ApiModule {
  const agent = makeAgentRoutes(registry, agentDeps); // the MCP terminal tools' calls (`?as=<manager id>`), checked there
  return {
    matches: (p) => clean(p) === SHELLS_PATH,
    isWrite: (method, p) => (method === "POST" || method === "PATCH" || method === "DELETE") && clean(p) === SHELLS_PATH,
    read: async (db: Database, url, req, session) => {
      const refused = checkRead(req, session) ?? notLoopback(req!) ?? unsupported();
      if (refused) return refused;
      try {
        const root = rootParam(db, url);
        const asked = await agent.read(root, url);
        return asked ?? Response.json({ items: registry.list(root).map((i) => ({ ...i, lastOutputAt: registry.lastOutputAt(i.id) })) }, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, `GET ${SHELLS_PATH}`);
      }
    },
    write: async (req, db, pathname, session, port) => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === SHELLS_PATH });
      if (!checked.ok) return checked.res;
      const refused = notLoopback(req) ?? unsupported();
      if (refused) return refused;
      const url = new URL(req.url);
      try {
        const root = rootParam(db, url);
        const body = (checked.body ?? {}) as Record<string, unknown>;
        if (url.searchParams.has("as") && req.method !== "DELETE") return await agent.write(root, url, req.method, body);
        if (req.method === "DELETE") {
          const id = url.searchParams.get("id") ?? "";
          const info = registry.list(root).find((i) => i.id === id);
          if (!info) return fail(HTTP.notFound, `shell ${id || "(none)"}: not found in this project`);
          // A running command cannot come back: the page asks the owner first, then sends `end=1`.
          const command = url.searchParams.get("end") === "1" ? null : agent.busy(id) ? "" : await registry.running(id);
          if (command !== null) return fail(HTTP.conflict, `a command is still running in ${info.title}`, { code: SHELL_RUNNING, command });
          await registry.close(id);
          return Response.json({ closed: true });
        }
        if (req.method === "PATCH") {
          const id = url.searchParams.get("id") ?? "";
          if (!registry.list(root).some((i) => i.id === id)) return fail(HTTP.notFound, `shell ${id || "(none)"}: not found in this project`);
          if (body.dismiss !== undefined) return registry.dismissSuggestion(id, String(body.dismiss)) ? Response.json({ dismissed: true }) : fail(HTTP.notFound, `shell ${id}: no such suggestion`); // the owner ran or dismissed a chip
          const renamed = registry.rename(id, optStr(body.title, "title") ?? "");
          if (!renamed) return fail(HTTP.notFound, `shell ${id}: not found in this project`);
          return renamed.ok ? Response.json(renamed.info) : fail(HTTP.conflict, renamed.error);
        }
        const [command, title] = [optStr(body.command, "command"), optStr(body.title, "title")];
        const [cols, rows] = [body.cols, body.rows];
        if ((cols !== undefined && !isSize(cols, MAX_COLS)) || (rows !== undefined && !isSize(rows, MAX_ROWS))) return fail(HTTP.badRequest, `cols must be 1-${MAX_COLS} and rows 1-${MAX_ROWS}`);
        return Response.json(registry.start(root, { command, title, cols: cols as number | undefined, rows: rows as number | undefined }), { status: HTTP.created });
      } catch (err) {
        if (err instanceof TypeError) return fail(HTTP.badRequest, `POST ${SHELLS_PATH}: ${err.message}`);
        return errorResponse(err, `${req.method} ${SHELLS_PATH}`);
      }
    },
  };
}

export const shellsModule: ApiModule = makeShellsModule();
