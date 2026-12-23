import { localDate } from "../config/config.smart.ts";
import { writeAtomic } from "../notes/notes.store.ts";
import { findingsPath, liveFindings, readFindings } from "../supervise/token.state.ts";
import { USUAL_TIMES } from "../supervise/token.watch.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isObject } from "./managers.service.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// The one line about what the token watch saves by itself (supervise/token.state.ts), and its Undo. An agent is refused, and a
// paired phone gets nothing and may not undo: the saving guards the owner's money. No money and no path is sent.
//   GET  /api/habits/saver?project=<folder>   { saver: Saver | null }
//   POST /api/habits/saver/undo               { project, day }

const BASE = "/api/habits/saver";
const UNDO = `${BASE}/undo`;
const FORBIDDEN = 403;

const refuseAgent = (req: Request | undefined): Response | null => (req && callerOfRequest(req)?.agent ? Response.json({ error: "Only the owner ends the saving: ask him" }, { status: FORBIDDEN }) : null);
const failed = (what: string, err: unknown) => Response.json({ error: `${what}: ${err instanceof Error ? err.message : String(err)}` }, { status: 500 });

export const tokenSaverModule: ApiModule = {
  matches: (p) => p === BASE || p === UNDO,
  isWrite: (method, p) => method === "POST" && p === UNDO,
  read(_db, url, req, _session, port) {
    const denied = refuseAgent(req);
    if (denied) return denied;
    if (url.pathname !== BASE) return Response.json({ error: `unknown endpoint ${url.pathname}` }, { status: 404 });
    const project = url.searchParams.get("project");
    if (!project || !req || port === undefined || !ownerPlace(req, port)) return Response.json({ saver: null });
    try {
      const day = localDate(new Date());
      const [newest] = liveFindings(project, day).sort((a, b) => b.at.localeCompare(a.at));
      if (!newest) return Response.json({ saver: null });
      const { hourUsd, usualUsd } = newest.numbers;
      const times = usualUsd && hourUsd >= USUAL_TIMES * usualUsd ? Math.round(hourUsd / usualUsd) : null;
      return Response.json({ saver: { day, cause: newest.cause, times } });
    } catch (err) {
      return failed(`GET ${BASE}`, err);
    }
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: pathname === UNDO });
    if (!checked.ok) return checked.res;
    const denied = refuseAgent(req);
    if (denied) return denied;
    if (!ownerPlace(req, port)) return Response.json({ error: "Undo this on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
    const { project, day } = isObject(checked.body) ? checked.body : {};
    if (typeof project !== "string" || typeof day !== "string") return Response.json({ error: "project and day are needed" }, { status: 400 });
    try {
      const ended = new Set(liveFindings(project, day).map((f) => f.project));
      if (ended.size) writeAtomic(findingsPath(), JSON.stringify(readFindings().map((f) => (f.day === day && ended.has(f.project) ? { ...f, undone: true } : f))));
      return Response.json({ ok: true });
    } catch (err) {
      return failed(`POST ${UNDO} (day ${day})`, err);
    }
  },
};
