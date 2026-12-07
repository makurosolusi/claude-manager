import { busyChats, busyText } from "../host/host.busy.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { restartHost } from "../host/host.restart.ts";
import { callerOfRequest } from "./access.guard.ts";
import { isLocal } from "./claude.auth.api.ts";

// POST /api/managers/host/restart starts an engine restart in the background and answers 202 at once (a host shutdown can
// take up to ~50 s); GET of the same path reports how it went, which the System card polls.

/** Where the last restart from the dashboard stands. `idle` = none since this dashboard started. */
export interface RestartStatus { state: "idle" | "restarting" | "done" | "failed"; at: string | null; pid?: number; error?: string }

const FORBIDDEN = 403;
const CONFLICT = 409;
let current: RestartStatus = { state: "idle", at: null };

/** The restart itself; tests replace it. A host that was not running is started instead. */
export const restartDeps = {
  busy: busyChats,
  restart: async (): Promise<number> => (await restartHost()) ?? (await ensureHost({ allowStart: true, explicit: true })).pid,
};

export const restartStatus = (): RestartStatus => current;

/** Forgets the last restart (tests share one process). */
export const resetRestartStatus = (): void => { current = { state: "idle", at: null }; };

/**
 * Who may restart: the owner's page on this computer only. A paired phone or a proxied request is refused (it suspends every
 * manager), and so is an agent: an in-process caller marked as a manager is one of the host's own chats, which a restart
 * would stop (the CLI refuses the same inside a host chat). An HTTP request from a chat can't pass checkWrite: it has no page token.
 */
export function refuseRestart(req: Request, port: number): Response | null {
  if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Restart the engine on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
  if (callerOfRequest(req)?.agent) return Response.json({ error: "An agent may not restart the engine: it would stop the agent's own chat. Ask the owner to use Restart engine in the app" }, { status: FORBIDDEN });
  return null;
}

/** Like the CLI's `host restart`: 409 `busy` naming the chats a restart would cut, unless the request body says `force`. */
export async function refuseBusy(body: unknown, deps = restartDeps): Promise<Response | null> {
  if ((body as { force?: unknown } | null | undefined)?.force === true) return null;
  const busy = await deps.busy();
  if (!busy.length) return null;
  return Response.json({ error: `Restart refused: ${busyText(busy)}. A restart would kill them; wait for them or restart anyway`, code: "busy", chats: busy }, { status: CONFLICT });
}

/** Starts a restart unless one is running (never two hosts at once) and returns the status to answer with. */
export function beginRestart(deps = restartDeps): RestartStatus {
  if (current.state === "restarting") return current;
  const at = new Date().toISOString();
  current = { state: "restarting", at };
  deps.restart().then(
    (pid) => { current = { state: "done", at, pid }; },
    (err: unknown) => {
      const error = err instanceof Error ? err.message : String(err);
      current = { state: "failed", at, error };
      console.error(`dashboard: engine restart failed: ${error}`);
    },
  );
  return current;
}
