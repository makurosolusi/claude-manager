import type { Database } from "bun:sqlite";
import { authStatus, type StatusDeps } from "../claude/claude.auth.ts";
import { cancelLogin, loginView, LoginRefused, startLogin, type LoginDeps } from "../claude/claude.auth.login.ts";
import type { AuthView } from "../claude/claude.auth.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, STATUS, trim } from "./policy.api.ts";
import { checkWrite, LOCAL_HOSTS } from "./write.guard.ts";

// GET /api/claude/auth, POST /api/claude/auth/login and /login/cancel. Sign-in happens in the owner's browser on the
// computer running claude-manager: no credential, code or e-mail passes through here, and a paired phone is refused.

export const AUTH_PATH = "/api/claude/auth";
const LOGIN_PATH = `${AUTH_PATH}/login`;
const CANCEL_PATH = `${LOGIN_PATH}/cancel`;
const ACCEPTED = 202;
const FORBIDDEN = 403;
const WRITE_PATHS = [LOGIN_PATH, CANCEL_PATH];

const reply = (error: string, code: string, status: number) => Response.json({ error, code }, { status });

export function makeClaudeAuthModule(deps: { status?: StatusDeps; login?: LoginDeps } = {}): ApiModule {
  const view = async (): Promise<AuthView> => ({ ...(await authStatus(deps.status)), login: loginView() });
  const isWrite = (m: string, p: string) => m === "POST" && WRITE_PATHS.includes(trim(p));
  return {
    matches: (p) => [AUTH_PATH, ...WRITE_PATHS].includes(trim(p)),
    isWrite,
    read: (_db: Database, url: URL) =>
      trim(url.pathname) !== AUTH_PATH ? undefined : view().then((v) => Response.json(v), (err) => errorResponse(err, `GET ${AUTH_PATH}`)),
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const path = trim(pathname);
      try {
        if (path === CANCEL_PATH) {
          cancelLogin();
          return Response.json(await view());
        }
        // checkWrite also admits a paired phone's origin; the browser and its localhost callback live on this computer.
        const origin = req.headers.get("origin");
        if (!LOCAL_HOSTS.some((h) => origin === `http://${h}:${port}`)) return reply("Sign in on the computer that runs claude-manager", "local-only", FORBIDDEN);
        try {
          startLogin(deps.login);
        } catch (err) {
          if (err instanceof LoginRefused) return reply(err.message, err.code, STATUS.conflict);
          throw err;
        }
        return Response.json(await view(), { status: ACCEPTED });
      } catch (err) {
        return errorResponse(err, `POST ${path}`);
      }
    },
  };
}

export const claudeAuthModule: ApiModule = makeClaudeAuthModule();
