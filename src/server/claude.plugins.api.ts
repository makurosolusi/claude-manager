import type { Database } from "bun:sqlite";
import { projectParam } from "../claude/claude.projects.ts";
import { makePluginService, PluginError, type PluginService } from "../claude/plugins.cli.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// Claude plugins (v0.8.0): GET lists installed and available plugins, POST runs one `claude plugin` verb (PLAN/17 §4).
// Reads work in read-only mode; the action goes through the write guard first.

const PLUGINS_PATH = "/api/claude/plugins";
const ACTION_PATH = `${PLUGINS_PATH}/action`;
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

function failure(err: unknown, what: string): Response {
  if (err instanceof PluginError) return Response.json({ error: err.message, ...err.extra }, { status: err.status });
  return errorResponse(err, what);
}

/** The module, with the plugin service injectable for tests. */
export function makeClaudePluginsModule(service: PluginService): ApiModule {
  return {
    matches: (p) => [PLUGINS_PATH, ACTION_PATH].includes(trim(p)),
    isWrite: (m, p) => m === "POST" && trim(p) === ACTION_PATH,
    read(_db, url) {
      if (trim(url.pathname) !== PLUGINS_PATH) return undefined;
      return service.list(url.searchParams.get("refresh") === "1").then((view) => Response.json(view), (err) => failure(err, `GET ${PLUGINS_PATH}`));
    },
    async write(req: Request, db: Database, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: trim(pathname) === ACTION_PATH });
      if (!checked.ok) return checked.res;
      const body = obj(checked.body);
      try {
        const project = projectParam(db, new URL(req.url));
        const outcome = await service.act({
          action: body.action as never, id: String(body.id ?? ""), scope: body.scope as never,
          confirm: body.confirm === true, cwd: project?.root ?? null,
        });
        return Response.json({ ...outcome, view: await service.list(true) }, { status: STATUS.ok });
      } catch (err) {
        return failure(err, `POST ${ACTION_PATH}`);
      }
    },
  };
}

export const claudePluginsModule: ApiModule = makeClaudePluginsModule(makePluginService());
