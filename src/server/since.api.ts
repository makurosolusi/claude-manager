import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { maskDeep } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/since: what happened while the owner was away, and the hints of Working now. For his pages only: an agent is refused, as on /api/needs.
//   GET  /api/since            { view: SinceView | null }
//   GET  /api/since/now?chat=  NowHints of that chat
//   POST /api/since/seen       { from }   he saw the card of the absence that began then

const BASE = "/api/since";
const NOW = `${BASE}/now`;
const SEEN = `${BASE}/seen`;

/** Sends one verb to the host; injectable so tests need no socket. */
export type SinceCaller = (req: HostCall) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const refuseAgent = (req: Request | undefined): Response | null => (req && callerOfRequest(req)?.agent ? Response.json({ error: "An agent may not read what happened while the owner was away: ask the owner" }, { status: 403 }) : null);

export function makeSinceModule(call: SinceCaller): ApiModule {
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && clean(p) === SEEN,
    async read(_db, url, req) {
      const denied = refuseAgent(req);
      if (denied) return denied;
      const path = clean(url.pathname);
      try {
        if (path === BASE) return Response.json({ view: maskDeep(await call({ verb: "since.get", args: {} })) });
        if (path === NOW) return Response.json(maskDeep(await call({ verb: "since.now", args: { managerId: url.searchParams.get("chat") ?? "" } })));
        return Response.json({ error: `unknown endpoint ${path}` }, { status: 404 });
      } catch (err) {
        return hostErrorResponse(err, `GET ${path}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === SEEN });
      if (!checked.ok) return checked.res;
      const denied = refuseAgent(req);
      if (denied) return denied;
      try {
        if (!isObject(checked.body) || typeof checked.body.from !== "number") throw new CliError("send { from } as a time in milliseconds");
        return Response.json(await call({ verb: "since.seen", args: { from: checked.body.from } }));
      } catch (err) {
        return hostErrorResponse(err, `POST ${SEEN}`);
      }
    },
  };
}

export const sinceModule: ApiModule = makeSinceModule((req) => hostCall(req));
