import { CliError } from "../cli.error.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { rootParam } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { checkRemovable, removeWorktree } from "./workspace.worktree.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/workspace/worktree?root= tells whether a worktree can be removed (and why not); POST {root} removes it. The POST is
// the owner's only: an agent's in-process request is refused.

export const WORKTREE_PATH = "/api/workspace/worktree";
const FORBIDDEN = 403;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";

export const worktreeModule: ApiModule = {
  matches: (p) => clean(p) === WORKTREE_PATH,
  isWrite: (method, p) => method === "POST" && clean(p) === WORKTREE_PATH,
  read: async (db, url) => {
    try {
      const r = await checkRemovable(rootParam(db, url));
      return Response.json(r.ok ? { removable: true } : { removable: false, reason: r.reason }, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      return errorResponse(err, `GET ${WORKTREE_PATH}`);
    }
  },
  write: async (req, db, pathname, session, port) => {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST" && clean(pathname) === WORKTREE_PATH });
    if (!checked.ok) return checked.res;
    if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner removes worktrees; an agent may not");
    try {
      const id = (checked.body as { root?: unknown } | null)?.root;
      if (typeof id !== "string") throw new CliError("root: expected a project id");
      await removeWorktree(rootParam(db, new URL(`http://local/?${new URLSearchParams({ root: id })}`)));
      return Response.json({ removed: true });
    } catch (err) {
      return errorResponse(err, `POST ${WORKTREE_PATH}`);
    }
  },
};
