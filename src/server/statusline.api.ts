import type { Database } from "bun:sqlite";
import { projectParam } from "../claude/claude.projects.ts";
import type { ReadOpts } from "../claude/settings.read.ts";
import { setStatusLine } from "../statusline/statusline.service.ts";
import { statusLineView } from "../statusline/statusline.status.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/statusline (?project=) and PUT { mode } with the user settings file's etag as If-Match. Undo = PUT the old mode.

export const STATUSLINE_PATH = "/api/statusline";

export function makeStatusLineModule(opts: ReadOpts = {}): ApiModule {
  const view = async (db: Database, url: URL) => Response.json(await statusLineView(projectParam(db, url)?.cwd ?? null, { ...opts, privacy: isPrivacy() }));
  const isWrite = (method: string, p: string) => method === "PUT" && trim(p) === STATUSLINE_PATH;
  return {
    matches: (p) => trim(p) === STATUSLINE_PATH,
    isWrite,
    read: async (db, url) => {
      try {
        return await view(db, url);
      } catch (err) {
        return errorResponse(err, `GET ${STATUSLINE_PATH}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const etag = req.headers.get("if-match");
      if (etag === null) return fail(STATUS.noEtag, "If-Match header is required");
      const mode = (checked.body as { mode?: unknown } | null)?.mode;
      if (mode !== "standard" && mode !== "minimal" && mode !== "off") return fail(STATUS.badRequest, "mode: expected standard, minimal or off");
      try {
        await setStatusLine(mode, etag);
        return await view(db, new URL(req.url));
      } catch (err) {
        return errorResponse(err, `PUT ${STATUSLINE_PATH}`);
      }
    },
  };
}

export const statusLineModule: ApiModule = makeStatusLineModule();
