import type { Database } from "bun:sqlite";
import { authStatus, sshKeychainLocked, type StatusDeps } from "../claude/claude.auth.ts";
import { readList } from "../claude/connection.store.ts";
import { cancelLogin, loginView, LoginRefused, startLogin, type LoginDeps } from "../claude/claude.auth.login.ts";
import type { AuthView } from "../claude/claude.auth.types.ts";
import { callerOfRequest, PROXY_HEADERS, requestInfo } from "./access.guard.ts";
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

/**
 * True for a request from the computer running claude-manager: its Origin (or, same-origin GETs send none, its Host) is loopback
 * AND the connection itself came from loopback without proxy headers (a client may forge both headers), or the request was built in this process.
 */
export const isLocal = (req: Request | undefined, url: URL, port?: number): boolean => {
  try {
    // A proxy header means a reverse proxy on this host may be relaying a remote client, so the peer proves nothing.
    if (req && !callerOfRequest(req) && (!requestInfo(req).loopback || PROXY_HEADERS.some((h) => req.headers.has(h)))) return false;
    const origin = req?.headers.get("origin");
    const u = origin ? new URL(origin) : url;
    return u.protocol === "http:" && LOCAL_HOSTS.includes(u.hostname) && (port === undefined || u.port === String(port));
  } catch {
    return false; // an unparsable Origin is not local
  }
};

const reply = (error: string, code: string, status: number) => Response.json({ error, code }, { status });

export function makeClaudeAuthModule(deps: { status?: StatusDeps; login?: LoginDeps; locked?: () => boolean } = {}): ApiModule {
  // "signed-out" is only what `claude auth status` saw here: a locked ssh keychain hides a login, and a token connection answers without one.
  const mayAnswer = (): boolean => (deps.locked ?? sshKeychainLocked)() || readList().entries.some((e) => e.kind === "token" && !e.paused);
  // The sign-in URL carries a one-time login; only the computer that runs the browser gets it.
  const view = async (local: boolean): Promise<AuthView> => {
    const login = loginView();
    const status = await authStatus(deps.status);
    return { ...status, ...(status.state === "signed-out" && mayAnswer() ? { mayAnswer: true as const } : {}), login: local ? login : { ...login, url: null } };
  };
  const isWrite = (m: string, p: string) => m === "POST" && WRITE_PATHS.includes(trim(p));
  return {
    matches: (p) => [AUTH_PATH, ...WRITE_PATHS].includes(trim(p)),
    isWrite,
    read: (_db: Database, url: URL, req?: Request, _session?, port?: number) =>
      trim(url.pathname) !== AUTH_PATH ? undefined : view(isLocal(req, url, port)).then((v) => Response.json(v), (err) => errorResponse(err, `GET ${AUTH_PATH}`)),
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const path = trim(pathname);
      try {
        // checkWrite also admits a paired phone's origin; the browser and its localhost callback live on this computer.
        if (!isLocal(req, new URL(req.url), port)) return reply("Sign in on the computer that runs claude-manager", "local-only", FORBIDDEN);
        if (path === CANCEL_PATH) {
          cancelLogin();
          return Response.json(await view(true));
        }
        try {
          startLogin(deps.login);
        } catch (err) {
          if (err instanceof LoginRefused) return reply(err.message, err.code, STATUS.conflict);
          throw err;
        }
        return Response.json(await view(true), { status: ACCEPTED });
      } catch (err) {
        return errorResponse(err, `POST ${path}`);
      }
    },
  };
}

export const claudeAuthModule: ApiModule = makeClaudeAuthModule();
