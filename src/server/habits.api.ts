import type { HabitsVerbs } from "../habits/habits.types.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { isPrivacy, maskDeep } from "./privacy.state.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// /api/habits: the one quiet suggestion of the Overview, and the owner's own rules a chat follows. An agent is refused, as on /api/since.
// A suggestion changes his settings, so it belongs to this computer (or his ssh tunnel): a paired phone gets none and may not answer one.
//   GET  /api/habits?unused=<widget>   { suggestion: Suggestion | null }
//   GET  /api/habits/rules?chat=<id>   { rules: OwnRule[] }
//   POST /api/habits/act               { id, act: "shown" | "close" | "undo" }

const BASE = "/api/habits";
const RULES = `${BASE}/rules`;
const ACT = `${BASE}/act`;
const FORBIDDEN = 403;

/** Sends one verb to the host; injectable so tests need no socket. */
export type HabitsCaller = (req: HostCall) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const refuseAgent = (req: Request | undefined): Response | null => (req && callerOfRequest(req)?.agent ? Response.json({ error: "A suggestion is for the owner to answer: ask him" }, { status: FORBIDDEN }) : null);

export function makeHabitsModule(call: HabitsCaller): ApiModule {
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && clean(p) === ACT,
    async read(_db, url, req, _session, port) {
      const denied = refuseAgent(req);
      if (denied) return denied;
      const path = clean(url.pathname);
      try {
        if (path === RULES) return Response.json({ rules: maskDeep(await call({ verb: "habits.rules", args: { managerId: url.searchParams.get("chat") ?? "" } })) });
        if (path !== BASE) return Response.json({ error: `unknown endpoint ${path}` }, { status: 404 });
        // Privacy mode masks paths, and a form filled with a masked folder would be wrong: nothing is offered while it is on.
        if (!req || port === undefined || !ownerPlace(req, port) || isPrivacy()) return Response.json({ suggestion: null });
        const unused = url.searchParams.get("unused");
        return Response.json({ suggestion: await call({ verb: "habits.get", args: unused ? { unused } : {} }) });
      } catch (err) {
        return hostErrorResponse(err, `GET ${path}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === ACT });
      if (!checked.ok) return checked.res;
      const denied = refuseAgent(req);
      if (denied) return denied;
      if (!ownerPlace(req, port)) return Response.json({ error: "Answer this on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
      try {
        const body = isObject(checked.body) ? checked.body : {};
        return Response.json(await call({ verb: "habits.act", args: { id: body.id, act: body.act } as HabitsVerbs["habits.act"]["args"] })); // the host checks both
      } catch (err) {
        return hostErrorResponse(err, `POST ${ACT}`);
      }
    },
  };
}

export const habitsModule: ApiModule = makeHabitsModule((req) => hostCall(req));
