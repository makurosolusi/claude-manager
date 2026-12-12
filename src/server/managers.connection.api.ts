import { callerOfRequest } from "./access.guard.ts";
import { fail, idPath } from "./managers.id.api.ts";
import { restartConnection } from "./managers.service.ts";

// POST /api/managers/:id/connection-restart: the health action "Restart when idle" / "Restart with <next>". Owner only.

const SUB = "connection-restart";
const FORBIDDEN = 403;
export const CONN_RESTART_REFUSED = "only the owner restarts a manager onto another Claude connection";

/** True for POST /api/managers/:id/connection-restart. */
export const isConnRestart = (method: string, path: string): boolean => method === "POST" && idPath(path)?.sub === SUB;

/** Runs the restart through the host (an agent caller gets 403); host errors go to the caller's error mapping. */
export async function connRestart(req: Request, path: string): Promise<Response> {
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, CONN_RESTART_REFUSED);
  return Response.json(await restartConnection(idPath(path)!.id));
}
