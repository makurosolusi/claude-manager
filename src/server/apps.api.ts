import { scanApps } from "../machine/apps.scan.ts";
import { quitApp, type QuitOpts } from "../machine/apps.quit.ts";
import { auditQuit } from "../machine/apps.quit.audit.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import type { AppQuitResult, AppQuitTarget, AppsView } from "./machine.types.ts";
import { fail, trim } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// GET /api/machine/apps: which apps use the memory and which of them could be closed (read-only).
// A manager reads it too (`machine apps`, so it can tell the owner what to close); privacy mode answers with an empty list instead of reading the apps.
// POST /api/machine/apps/quit { asn, pid, startedAt, bundleId, mode: "show" | "quit" | "force", confirm: true, confirmForce? }: only the owner's page on this very
// computer (an agent, a paired phone or a tunnel is refused, and the attempt is audited); the app is rechecked and refused unless it is still the one listed.

export const APPS_PATH = "/api/machine/apps";
export const QUIT_PATH = "/api/machine/apps/quit";
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_ALLOWED = 405;
const UNSUPPORTED = 501;
const NO_STORE = { "Cache-Control": "no-store" };
const MODES = ["show", "quit", "force"];

/** Seconds the quit route may stay quiet: it waits QUIT_WAIT_MS (10 s) for the app, and Bun cuts a quiet request after 10 s. */
export const QUIT_IDLE_S = 30;

/** Gives the quit request QUIT_IDLE_S before Bun cuts it; other paths are left alone. */
export function extendQuitIdle(path: string, req: Request, server: { timeout(req: Request, seconds: number): void }): void {
  if (path === QUIT_PATH) server.timeout(req, QUIT_IDLE_S);
}

const hidden = (): AppsView => ({ supported: true, apps: [], availableBytes: 0, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: new Date().toISOString(), privacy: true });

/** The target from a request body, or null unless every identity field and `confirm: true` are there. */
function targetOf(b: Record<string, unknown>): AppQuitTarget | null {
  const { asn, pid, startedAt, bundleId, mode } = b;
  if (b.confirm !== true || typeof asn !== "string" || typeof startedAt !== "string" || typeof bundleId !== "string" || !bundleId) return null;
  if (typeof pid !== "number" || !Number.isInteger(pid) || typeof mode !== "string" || !MODES.includes(mode)) return null;
  return { asn, pid, startedAt, bundleId, mode: mode as AppQuitTarget["mode"], confirm: true, ...(b.confirmForce === true ? { confirmForce: true as const } : {}) };
}

async function quit(req: Request, session: Parameters<ApiModule["write"]>[3], port: number, quitOpts: QuitOpts): Promise<Response> {
  const caller = callerOfRequest(req);
  const who = { agent: !!caller?.agent, id: caller?.id ?? null };
  const refuse = (status: number, error: string, b?: Record<string, unknown>) => {
    const warn = auditQuit(who, String(b?.mode ?? "-"), b?.bundleId, b?.pid, "refused");
    if (warn) console.warn(`machine: ${warn}`);
    return fail(status, error);
  };
  if (caller?.agent) return refuse(FORBIDDEN, "Only the owner's page closes apps on this computer.");
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
  if (!checked.ok) {
    // A bad token, origin or content type: audited too, with no target (the body was never read).
    const warn = auditQuit(who, "-", undefined, undefined, "refused");
    if (warn) console.warn(`machine: ${warn}`);
    return checked.res;
  }
  const b = (checked.body ?? {}) as Record<string, unknown>;
  if (!isLocal(req, new URL(req.url), port)) return refuse(FORBIDDEN, "Apps close only on the computer that runs claude-manager.", b);
  const platform = quitOpts.platform ?? process.platform;
  if (platform !== "darwin") return refuse(UNSUPPORTED, `closing apps: not supported on ${platform}`, b);
  const target = targetOf(b);
  if (!target) return refuse(BAD_REQUEST, "expected asn, pid, startedAt, bundleId, mode (show, quit or force) and confirm: true", b);
  const result: AppQuitResult = await quitApp(target, { ...quitOpts, who });
  return Response.json(result);
}

/** The module; the scan and the quit's tools are injectable for tests. */
export function makeAppsModule(scan: () => Promise<AppsView> = scanApps, quitOpts: QuitOpts = {}): ApiModule {
  return {
    matches: (p) => trim(p) === APPS_PATH || trim(p) === QUIT_PATH,
    isWrite: (method, p) => method === "POST" && trim(p) === QUIT_PATH,
    read: async (_db, url, req, session) => {
      if (trim(url.pathname) === QUIT_PATH) return fail(NOT_ALLOWED, "method not allowed");
      const refused = checkRead(req, session);
      if (refused) return refused;
      return Response.json(isPrivacy() ? hidden() : await scan(), { headers: NO_STORE });
    },
    write: (req, _db, _p, session, port) => quit(req, session, port, quitOpts),
  };
}

export const appsModule: ApiModule = makeAppsModule();
