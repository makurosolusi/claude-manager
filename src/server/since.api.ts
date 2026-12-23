import { CliError } from "../cli.error.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import type { SinceView } from "../since/since.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { maskDeep } from "./privacy.state.ts";
import { makeSummary, type SummaryDeps } from "./since.summary.ts";
import { checkWrite } from "./write.guard.ts";

// /api/since: what happened while the owner was away, and the hints of Working now. For his pages only: an agent is refused, as on /api/needs.
//   GET  /api/since            { view: SinceView | null }
//   GET  /api/since/now?chat=  NowHints of that chat
//   POST /api/since/seen       { from }   he saw the card of the absence that began then
//   POST /api/since/summary    { from }   SinceSummary of that absence: one small model call, on his click

const BASE = "/api/since";
const NOW = `${BASE}/now`;
const SEEN = `${BASE}/seen`;
const SUMMARY = `${BASE}/summary`;

/** Sends one verb to the host; injectable so tests need no socket. */
export type SinceCaller = (req: HostCall) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const refuseAgent = (req: Request | undefined): Response | null => (req && callerOfRequest(req)?.agent ? Response.json({ error: "An agent may not read what happened while the owner was away: ask the owner" }, { status: 403 }) : null);
const isWritePath = (p: string) => clean(p) === SEEN || clean(p) === SUMMARY;

export function makeSinceModule(call: SinceCaller, summaryDeps: SummaryDeps = { now: () => new Date() }): ApiModule {
  const summary = makeSummary(summaryDeps);
  /** The last absence a page was given: the host drops it once he has seen it, while the card he reads can still be summarised. */
  let given: SinceView | null = null;
  const view = async () => {
    const v = ((await call({ verb: "since.get", args: {} })) ?? null) as SinceView | null;
    given = v ?? given;
    return v;
  };
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && isWritePath(p),
    async read(_db, url, req) {
      const denied = refuseAgent(req);
      if (denied) return denied;
      const path = clean(url.pathname);
      try {
        if (path === BASE) return Response.json({ view: maskDeep(await view()) });
        if (path === NOW) return Response.json(maskDeep(await call({ verb: "since.now", args: { managerId: url.searchParams.get("chat") ?? "" } })));
        return Response.json({ error: `unknown endpoint ${path}` }, { status: 404 });
      } catch (err) {
        return hostErrorResponse(err, `GET ${path}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
      if (!checked.ok) return checked.res;
      const denied = refuseAgent(req);
      if (denied) return denied;
      const path = clean(pathname);
      try {
        if (!isObject(checked.body) || typeof checked.body.from !== "number") throw new CliError("send { from } as a time in milliseconds");
        const { from } = checked.body;
        if (path === SEEN) return Response.json(await call({ verb: "since.seen", args: { from } }));
        const asked = [given, given?.span.from === from ? null : await view()].find((v) => v?.span?.from === from) ?? null;
        return await summary(db, asked, req.signal);
      } catch (err) {
        return hostErrorResponse(err, `POST ${path}`);
      }
    },
  };
}

export const sinceModule: ApiModule = makeSinceModule((req) => hostCall(req));
