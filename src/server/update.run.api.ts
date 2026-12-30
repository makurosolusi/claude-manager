import { CliError, REASON_STATUS } from "../cli.error.ts";
import { defaultDeps } from "../service/service.manager.ts";
import { allowAgain, heldBackMessage, heldBackOf } from "../update/update.held.ts";
import type { UpdateRunRequest } from "../update/update.offer.types.ts";
import { currentRun, probeUrlFor, realRunDeps, type RunDeps, startUpdateRun } from "../update/update.run.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { trim } from "./policy.api.ts";
import { updateView } from "./update.api.ts";
import { checkWrite, isTunnelRequest } from "./write.guard.ts";
import { shells } from "./workspace.shells.ts";

// GET /api/update/run: how the update the Update button started stands (read from the helper's state file, so any
// dashboard process answers it, also the one that replaced the old one). POST starts one ({} update, {again: true} update
// to a held-back version, {to: "previous"} go back): 202, or 409 when one runs, this copy can't be updated or the newest
// version is held back. The helper itself is update.helper.ts; the page polls this.

export const UPDATE_RUN_PATH = "/api/update/run";
const FORBIDDEN = 403;
const ACCEPTED = 202;
const BAD_REQUEST = 400;

/** What the module needs of the system; tests pass fakes. */
export interface UpdateRunEnv { run: () => RunDeps; openShells: () => number; /** The newer release on offer, else null. */ latest: () => Promise<string | null> }

const realEnv = (): UpdateRunEnv => ({
  run: () => realRunDeps(defaultDeps(true).supervised),
  openShells: () => shells.openCount(),
  latest: async () => {
    const view = await updateView();
    return view.newer ? view.latest : null;
  },
});

/** The body, when it is exactly one of the three requests. */
function parseRequest(body: unknown): UpdateRunRequest | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const entries = Object.entries(body);
  if (entries.length === 0) return {};
  const [key, value] = entries[0]!;
  if (entries.length > 1) return undefined;
  if (key === "again" && value === true) return { again: true };
  return key === "to" && value === "previous" ? { to: "previous" } : undefined;
}

/**
 * Who may press Update: the owner's page on this computer, or through the owner's own ssh tunnel to it (the same
 * person; access.guard already treats the tunnel as loopback). A paired phone or a proxied request is refused, and so
 * is an agent: an in-process caller marked as a manager is one of the host's own chats.
 */
export function refuseUpdate(req: Request, port: number): Response | null {
  if (callerOfRequest(req)?.agent) return Response.json({ error: "An agent may not update claude-manager. Ask the owner to use Update in the app" }, { status: FORBIDDEN });
  if (isLocal(req, new URL(req.url), port) || isTunnelRequest(req)) return null;
  return Response.json({ error: "Update claude-manager on the computer that runs it", code: "local-only" }, { status: FORBIDDEN });
}

/** `env` is injectable for tests. */
export function makeUpdateRunModule(env: () => UpdateRunEnv = realEnv): ApiModule {
  return {
    matches: (p) => trim(p) === UPDATE_RUN_PATH,
    isWrite: (method, p) => method === "POST" && trim(p) === UPDATE_RUN_PATH,
    read: (_db, _url) => {
      const e = env();
      const d = e.run();
      return Response.json({ run: currentRun(d), supervised: d.supervised, openShells: e.openShells() }, { headers: { "Cache-Control": "no-store" } });
    },
    write: async (req, _db, _pathname, session, port) => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
      if (!checked.ok) return checked.res;
      const refused = refuseUpdate(req, port);
      if (refused) return refused;
      const request = parseRequest(checked.body);
      if (!request) return Response.json({ error: 'the body must be {}, {"again": true} or {"to": "previous"}' }, { status: BAD_REQUEST });
      try {
        const e = env();
        const back = "to" in request;
        const latest = back ? null : await e.latest();
        const again = "again" in request;
        const held = latest && !again ? heldBackOf(latest) : null;
        if (latest && held) return Response.json({ error: heldBackMessage(latest, held) }, { status: REASON_STATUS.conflict });
        const run = await startUpdateRun(probeUrlFor(session.access?.bind, port), e.run(), { back });
        // Only once a run really started: a refused one leaves the version held back.
        if (again && latest) allowAgain(latest);
        return Response.json({ run }, { status: ACCEPTED });
      } catch (err) {
        if (err instanceof CliError) return Response.json({ error: err.message }, { status: REASON_STATUS[err.reason] });
        console.error(`dashboard: starting the update failed: ${(err as Error).message}`);
        return Response.json({ error: `could not start the update: ${(err as Error).message}` }, { status: REASON_STATUS.server });
      }
    },
  };
}

export const updateRunModule = makeUpdateRunModule();
