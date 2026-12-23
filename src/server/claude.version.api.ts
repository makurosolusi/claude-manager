import { basename } from "node:path";
import { updateRemotesClaude, type RemoteClaudeResult } from "../claude/claude.remotes.ts";
import type { ClaudeStatus } from "../host/claude.version.host.ts";
import { hostCall } from "../host/host.client.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { hostErrorResponse } from "./managers.service.ts";
import { nodesApiDeps } from "./nodes.read.api.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy, maskPaths, privatePath } from "./privacy.state.ts";
import { ownerPlace } from "./telegram.api.ts";
import { checkWrite } from "./write.guard.ts";

// The host's Claude Code check for Settings › Claude and the banner's Re-check:
//   GET  /api/claude/version                -> ClaudeStatus (the binary chats run, its version, when checked, every install)
//   POST /api/claude/version/recheck        -> ClaudeStatus after a fresh check (the banner clears or changes at once)
//   POST /api/claude/version/undo-newest    -> ClaudeStatus; PATH's Claude Code runs again, not the picked newer one (owner only)
//   POST /api/claude/remotes/update { node? } -> { results } (owner only, from this computer: `nodes claude-update` over ssh)

export const CLAUDE_VERSION_PATH = "/api/claude/version";
const RECHECK_PATH = `${CLAUDE_VERSION_PATH}/recheck`;
const REMOTES_PATH = "/api/claude/remotes/update";
const UNDO_PATH = `${CLAUDE_VERSION_PATH}/undo-newest`;
const FORBIDDEN = 403;
/** Routes that wait on an updater or version reads; Bun's 10 s idle cut would end them early (Bun allows at most 255 s). */
export const CLAUDE_LONG_PATHS: ReadonlySet<string> = new Set([RECHECK_PATH, UNDO_PATH, REMOTES_PATH, "/api/managers/host/claude-update"]);
export const CLAUDE_API_IDLE_S = 255;
const PATHS = new Set([CLAUDE_VERSION_PATH, RECHECK_PATH, UNDO_PATH, REMOTES_PATH]);

/** The status as this page may see it: paths in their `~` form in privacy mode, file names only for another device. */
export function statusView(s: ClaudeStatus, local: boolean): ClaudeStatus {
  const shown = (p: string) => (local ? privatePath(p) : basename(p));
  return {
    ...s, path: s.path && shown(s.path), error: s.error && (local ? maskPaths(s.error) : "the version could not be read"),
    installs: s.installs.map((i) => ({ ...i, path: shown(i.path) })),
  };
}

export const claudeVersionModule: ApiModule = {
  matches: (p) => PATHS.has(trim(p)),
  isWrite: (m, p) => m === "POST" && trim(p) !== CLAUDE_VERSION_PATH && PATHS.has(trim(p)),
  async read(_db, url, req, _session, port) {
    if (trim(url.pathname) !== CLAUDE_VERSION_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
    try {
      return Response.json(statusView(await hostCall<ClaudeStatus>({ verb: "claude.status", args: {} }), isLocal(req, url, port)));
    } catch (err) {
      return hostErrorResponse(err, `GET ${CLAUDE_VERSION_PATH}`);
    }
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: claudeVersionModule.isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const path = trim(pathname);
    try {
      if (path === RECHECK_PATH) return Response.json(statusView(await hostCall<ClaudeStatus>({ verb: "claude.recheck", args: {} }), isLocal(req, new URL(req.url), port)));
      if (path === UNDO_PATH) {
        ownerOnly(callerOfRequest(req), "choose which Claude Code runs");
        return Response.json(statusView(await hostCall<ClaudeStatus>({ verb: "claude.newest.undo", args: {} }), isLocal(req, new URL(req.url), port)));
      }
      ownerOnly(callerOfRequest(req), "update Claude Code on the remotes");
      if (!ownerPlace(req, port)) return Response.json({ error: "Update Claude Code on the remotes from the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
      const node = (checked.body as { node?: unknown } | null)?.node;
      if (node !== undefined && typeof node !== "string") return fail(STATUS.badRequest, "node: expected a node name");
      const db = nodesApiDeps.openDb(false);
      try {
        const results: RemoteClaudeResult[] = db ? await updateRemotesClaude({ db, ssh: nodesApiDeps.runSsh }, node) : [];
        return Response.json({ results: isPrivacy() ? results.map((r) => ({ ...r, message: maskPaths(r.message) })) : results });
      } finally {
        db?.close();
      }
    } catch (err) {
      return hostErrorResponse(err, `POST ${path}`);
    }
  },
};
