import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import type { ApiModule } from "./api.routes.ts";
import type { Board } from "../board/board.types.ts";
import { hostDownResponse } from "./host.down.ts";
import { withRequestCost } from "./request.cost.ts";
import { isPrivacy, maskDeep } from "./privacy.state.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/managers/:id/board: one manager's Work board from the host (it owns the workers and the tasks). Read-only. In privacy
// mode every path in it (task titles, commands) is masked like the other APIs do. Sits before the managers module, whose
// /api/managers/* prefix would swallow it.

const ROUTE = /^\/api\/managers\/([^/]+)\/board$/;
const BAD_REQUEST = 400;

/** Sends one verb to the host; injectable so tests need no socket. */
export type BoardHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultBoardCall: BoardHostCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** Host errors as HTTP: its own status passes through, host down is 503 + start-host. Anything else is a bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/** The module, with the host caller injectable for tests. */
export function makeBoardModule(call: BoardHostCaller): ApiModule {
  return {
    matches: (p) => ROUTE.test(clean(p)),
    isWrite: () => false,
    read(db, url, req, session) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      const id = ROUTE.exec(clean(url.pathname))?.[1] ?? "";
      if (!isSafeSessionId(id)) return Response.json({ error: "invalid manager id" }, { status: BAD_REQUEST });
      return call({ verb: "board", args: { managerId: id } }).then((r) => {
        const board = withRequestCost(db, r as Board);
        return Response.json(isPrivacy() ? maskDeep(board) : board);
      }, hostFailure);
    },
    write: async () => Response.json({ error: "not found" }, { status: 404 }),
  };
}

export const boardModule: ApiModule = makeBoardModule(defaultBoardCall);
