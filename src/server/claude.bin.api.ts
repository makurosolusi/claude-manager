import type { Database } from "bun:sqlite";
import { checkClaudeBin, type ClaudeSource, resolveClaudeBin } from "../claude/claude.bin.ts";
import { applyConfig } from "../config/config.apply.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { errorResponse, STATUS, trim } from "./policy.api.ts";
import { maskPaths, privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET/PUT /api/claude/binary: where Claude Code is (Claude page, and the "not found" cards), and the owner's custom path.
// GET resolves afresh (the "Find again" button). PUT takes { path } (null = find it automatically again), proves the
// path runs as Claude Code before saving, and only from this computer: a paired phone may not pick a program to run.

export const BINARY_PATH = "/api/claude/binary";
const FORBIDDEN = 403;

export interface ClaudeBinView {
  found: boolean;
  /** Null for a request from another device. */
  path: string | null;
  source: ClaudeSource | null;
  version: string | null;
  /** Why a found binary gave no version, or why the custom path is unusable. */
  problem: string | null;
  /** A custom path is saved (Reset shows). */
  custom: boolean;
  /** The request came from this computer: only then may the page set a path. */
  local: boolean;
}

/** The live resolution with its version. `local` false hides the path. */
export async function binaryView(local: boolean): Promise<ClaudeBinView> {
  const bin = resolveClaudeBin(true);
  let version: string | null = null;
  let problem: string | null = null;
  if (bin.found || bin.source === "config") {
    try {
      version = await checkClaudeBin(bin.path);
    } catch (err) {
      problem = (err as Error).message;
    }
  }
  const path = local && bin.source ? privatePath(bin.path) : null;
  // No check ran but the resolver knows why nothing usable was found (an npm .cmd launcher on Windows).
  const shown = problem ? (local ? maskPaths(problem) : "the saved path does not run Claude Code") : bin.hint && local ? maskPaths(bin.hint) : null;
  return { found: bin.found, path, source: bin.source, version, problem: shown, custom: bin.source === "config", local };
}

const reply = (error: string, status: number, code?: string) => Response.json({ error, ...(code ? { code } : {}) }, { status });
const local = (req: Request | undefined, url: URL, port?: number) => isLocal(req, url, port);

export const claudeBinModule: ApiModule = {
  matches: (p) => trim(p) === BINARY_PATH,
  isWrite: (m, p) => m === "PUT" && trim(p) === BINARY_PATH,
  read: (_db: Database, url: URL, req?: Request, _session?, port?: number) =>
    binaryView(local(req, url, port)).then((v) => Response.json(v), (err) => errorResponse(err, `GET ${BINARY_PATH}`)),
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: claudeBinModule.isWrite(req.method, pathname) });
    if (!checked.ok) return checked.res;
    if (!local(req, new URL(req.url), port)) return reply("Set Claude Code's location on the computer that runs claude-manager", FORBIDDEN, "local-only");
    const path = (checked.body as { path?: unknown } | null)?.path;
    if (path !== null && (typeof path !== "string" || !path.trim())) return reply("body must be { path: string | null }", STATUS.badRequest);
    try {
      if (path !== null) await checkClaudeBin(path.trim());
    } catch (err) {
      return reply(maskPaths((err as Error).message), STATUS.badRequest, "not-claude");
    }
    try {
      await applyConfig((c) => {
        const { claudePath: _old, ...rest } = c;
        return path === null ? rest : { ...rest, claudePath: path.trim() };
      }, { skipUnchanged: true });
      return Response.json(await binaryView(true));
    } catch (err) {
      return errorResponse(err, `PUT ${BINARY_PATH}`);
    }
  },
};
