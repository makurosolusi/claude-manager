import type { Database } from "bun:sqlite";
import { HostDownError, hostCall } from "../host/host.client.ts";
import { projectParam } from "../claude/claude.projects.ts";
import { makePluginService, PluginError, type PluginService } from "../claude/plugins.cli.ts";
import { updateMarketplace } from "../claude/plugins.update.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// Claude plugins (v0.8.0): GET lists installed and available plugins, POST /action runs one `claude plugin` verb, POST /refresh re-lists past the cache (PLAN/17 §4).
// Reads work in read-only mode; the action goes through the write guard first.

const PLUGINS_PATH = "/api/claude/plugins";
const ACTION_PATH = `${PLUGINS_PATH}/action`;
const REFRESH_PATH = `${PLUGINS_PATH}/refresh`;
const MARKETPLACE_PATH = `${PLUGINS_PATH}/marketplace`;
const WRITE_PATHS = [ACTION_PATH, REFRESH_PATH, MARKETPLACE_PATH];
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

function failure(err: unknown, what: string): Response {
  if (err instanceof PluginError) return Response.json({ error: err.message, ...err.extra }, { status: err.status });
  return errorResponse(err, what);
}

/** Open chats take the changed plugins by themselves. The change is made either way, so a failure here is only logged. */
async function reloadChats(reload: () => Promise<unknown>): Promise<void> {
  try {
    await reload();
  } catch (err) {
    // No host: no chat runs, and the next one starts with the plugins as they are.
    if (!(err instanceof HostDownError)) console.error(`claude-manager: telling open chats to reload plugins failed: ${(err as Error).message}`);
  }
}

/** The module, with the plugin service and the word to the open chats injectable for tests. */
export function makeClaudePluginsModule(service: PluginService, reload: () => Promise<unknown> = async () => {}): ApiModule {
  return {
    matches: (p) => [PLUGINS_PATH, ...WRITE_PATHS].includes(trim(p)),
    isWrite: (m, p) => m === "POST" && WRITE_PATHS.includes(trim(p)),
    // `read` gets no request, so no token can be checked: GET never forces a spawn (`?refresh=1` is ignored). Fresh data comes from the action answer.
    read(_db, url) {
      if (trim(url.pathname) !== PLUGINS_PATH) return undefined;
      return service.list().then((view) => Response.json({ ...view, busy: service.busy() }), (err) => failure(err, `GET ${PLUGINS_PATH}`));
    },
    async write(req: Request, db: Database, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: WRITE_PATHS.includes(trim(pathname)) });
      if (!checked.ok) return checked.res;
      if (trim(pathname) === REFRESH_PATH) {
        // A token-checked spawn on demand: GET never forces one. The shared in-flight list means a double click is one spawn.
        return service.list(true).then((view) => Response.json({ ...view, busy: service.busy() }), (err) => failure(err, `POST ${REFRESH_PATH}`));
      }
      const body = obj(checked.body);
      if (trim(pathname) === MARKETPLACE_PATH) {
        if (body.action !== "update") return failure(new PluginError(STATUS.badRequest, 'action: expected "update"'), `POST ${MARKETPLACE_PATH}`);
        return updateMarketplace(service, body.name).then(
          async (outcome) => (await reloadChats(reload), Response.json({ ...outcome, view: { ...(await service.list(true)), busy: null } })),
          (err) => failure(err, `POST ${MARKETPLACE_PATH}`),
        );
      }
      try {
        const project = projectParam(db, new URL(req.url));
        const outcome = await service.act({
          action: body.action as never, id: String(body.id ?? ""), scope: body.scope as never,
          confirm: body.confirm === true, cwd: project?.root ?? null,
          ...(typeof body.projectPath === "string" ? { projectPath: body.projectPath } : {}), // only selects among listed rows
        });
        await reloadChats(reload);
        return Response.json({ ...outcome, view: { ...(await service.list(true)), busy: null } }, { status: STATUS.ok });
      } catch (err) {
        return failure(err, `POST ${ACTION_PATH}`);
      }
    },
  };
}

export const claudePluginsModule: ApiModule = makeClaudePluginsModule(makePluginService(), () => hostCall({ verb: "claude.plugins.reload", args: {} }));
