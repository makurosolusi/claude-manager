import { appWay, launch, type AppWay } from "../commands/open.app.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { fail } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/app-window {} -> { ok: true, way: "installed" | "window" }
// Opens the dashboard in a window of its own, for the video button (docs/break.md): a browser tab cannot resize itself to make room.
// Only for the owner's page on this very computer. The address is this dashboard's own; nothing is read from the request body.

const ROUTE = "/api/app-window";
const FORBIDDEN = 403;
const NOT_ALLOWED = 405;
const UNSUPPORTED = 501;
const BAD_GATEWAY = 502;

async function open(req: Request, session: Parameters<ApiModule["write"]>[3], port: number, wayTo: (url: string) => Promise<AppWay>, start: (argv: string[]) => void): Promise<Response> {
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner's page opens windows on this computer.");
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
  if (!checked.ok) return checked.res;
  if (!isLocal(req, new URL(req.url), port)) return fail(FORBIDDEN, "Windows open only on the computer that runs claude-manager.");
  const url = `http://127.0.0.1:${port}/`;
  let program = "the browser search";
  try {
    const way = await wayTo(url);
    if (way.way === "browser") return fail(UNSUPPORTED, way.why);
    program = way.argv[0]!;
    start(way.argv);
    return Response.json({ ok: true, way: way.way });
  } catch (err) {
    return fail(BAD_GATEWAY, `open a window for ${url} with ${program}: ${(err as Error).message}`);
  }
}

/** The module; the search for a browser and the launcher are injectable for tests. */
export function makeAppWindowModule(wayTo: (url: string) => Promise<AppWay> = appWay, start: (argv: string[]) => void = launch): ApiModule {
  return {
    matches: (p) => p.replace(/\/+$/, "") === ROUTE,
    isWrite: (method, p) => method === "POST" && p.replace(/\/+$/, "") === ROUTE,
    read: () => fail(NOT_ALLOWED, "method not allowed"),
    write: (req, _db, _p, session, port) => open(req, session, port, wayTo, start),
  };
}

export const appWindowModule: ApiModule = makeAppWindowModule();
