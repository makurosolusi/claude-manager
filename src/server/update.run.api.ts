import { CliError, REASON_STATUS } from "../cli.error.ts";
import { defaultDeps } from "../service/service.manager.ts";
import { currentRun, probeUrlFor, realRunDeps, type RunDeps, startUpdateRun } from "../update/update.run.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { trim } from "./policy.api.ts";
import { checkWrite, isTunnelRequest } from "./write.guard.ts";
import { shells } from "./workspace.shells.ts";

// GET /api/update/run: how the update the Update button started stands (read from the helper's state file, so any
// dashboard process answers it, also the one that replaced the old one). POST starts one: 202, or 409 when one runs or
// this copy can't be updated. The helper itself is update.helper.ts; the page polls this.

export const UPDATE_RUN_PATH = "/api/update/run";
const FORBIDDEN = 403;
const ACCEPTED = 202;

/** What the module needs of the system; tests pass fakes. */
export interface UpdateRunEnv { run: () => RunDeps; openShells: () => number }

const realEnv = (): UpdateRunEnv => ({ run: () => realRunDeps(defaultDeps(true).supervised), openShells: () => shells.openCount() });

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
      try {
        const run = await startUpdateRun(probeUrlFor(session.access?.bind, port), env().run());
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
