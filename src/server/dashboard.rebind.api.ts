import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { defaultDeps } from "../service/service.manager.ts";
import { RESTART_EXIT_CODE } from "../service/service.units.ts";
import { boundUrls, callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { armPending, BIND_CONFIRM_MS, confirmPending, cooldownLeft, livePending, type Bind } from "./dashboard.bind.pending.ts";
import { trim } from "./policy.api.ts";
import { checkWrite, isTunnelRequest } from "./write.guard.ts";

// POST /api/dashboard/rebind applies the saved dashboard address and port now: it arms the pending marker, answers with
// the new URLs and exits 75 so the service restarts on them. POST /api/dashboard/rebind/confirm is the new page's proof
// it arrived (dashboard.bind.pending.ts reverts the old values when none comes).

export const REBIND_PATH = "/api/dashboard/rebind";
export const CONFIRM_PATH = `${REBIND_PATH}/confirm`;
const HTTP = { forbidden: 403, conflict: 409, internal: 500 } as const;
/** Lets the answer flush before the supervised process exits. */
const EXIT_DELAY_MS = 300;
const MS_PER_MIN = 60_000;

/** What the module needs of the system; tests pass fakes. */
export interface RebindEnv { supervised: () => boolean; saved: () => Promise<Bind>; exit: (code: number) => void }

const realEnv = (): RebindEnv => ({
  supervised: () => defaultDeps(true).supervised,
  saved: async () => {
    const { DEFAULT_DASHBOARD_PORT } = await import("./dashboard.api.ts"); // lazy: dashboard.api imports the route table that imports this file
    const config = await loadConfig();
    return { host: managersSettings(config).settings.dashboardHost, port: config.dashboardPort ?? DEFAULT_DASHBOARD_PORT };
  },
  exit: (c) => process.exit(c),
});

const fail = (status: number, error: string, code?: string) => Response.json({ error, ...(code ? { code } : {}) }, { status });

/** Who may apply: the owner's page on this computer or through his own ssh tunnel; never an agent, a paired phone or a proxy. */
export function refuseRebind(req: Request, port: number): Response | null {
  if (callerOfRequest(req)?.agent) return fail(HTTP.forbidden, "An agent may not change the dashboard address. Ask the owner to use Apply now in Settings");
  if (isLocal(req, new URL(req.url), port) || isTunnelRequest(req)) return null;
  return fail(HTTP.forbidden, "Change the dashboard address on the computer that runs claude-manager", "local-only");
}

/** `env` is injectable for tests. */
export function makeRebindModule(env: () => RebindEnv = realEnv): ApiModule {
  return {
    matches: (p) => trim(p) === REBIND_PATH || trim(p) === CONFIRM_PATH,
    isWrite: (method, p) => method === "POST" && (trim(p) === REBIND_PATH || trim(p) === CONFIRM_PATH),
    read: () => fail(404, "unknown endpoint"),
    write: async (req, _db, pathname, session, port) => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
      if (!checked.ok) return checked.res;
      if (trim(pathname) === CONFIRM_PATH) {
        const nonce = (checked.body as { nonce?: unknown } | undefined)?.nonce;
        return confirmPending(nonce) ? Response.json({ ok: true }) : fail(HTTP.conflict, "No dashboard address change is waiting for this confirmation");
      }
      const refused = refuseRebind(req, port);
      if (refused) return refused;
      const e = env();
      if (!e.supervised()) return fail(HTTP.conflict, "This dashboard was started by hand, so it can't restart itself. Restart it from its terminal, or install the service: claude-manager service install");
      if (livePending()) return fail(HTTP.conflict, "A change of the dashboard address is already waiting for its confirmation");
      const wait = cooldownLeft();
      if (wait > 0) return fail(HTTP.conflict, `The last change of the dashboard address did not work and went back. Try again in ${Math.ceil(wait / MS_PER_MIN)} min (the service manager allows only a few restarts in a row, and another failure now could leave the dashboard down)`, "cooldown");
      try {
        const next = await e.saved();
        const previous = { host: session.access?.bind ?? next.host, port };
        if (previous.host === next.host && previous.port === next.port) return fail(HTTP.conflict, "The dashboard already uses the saved address and port");
        armPending(previous, next);
        setTimeout(() => e.exit(RESTART_EXIT_CODE), EXIT_DELAY_MS);
        return Response.json({ urls: boundUrls(next.host, next.port), confirmWithinMs: BIND_CONFIRM_MS }, { status: 202 });
      } catch (err) {
        const msg = (err as Error).message;
        if (err instanceof CliError) return fail(HTTP.conflict, msg);
        console.error(`dashboard: applying the dashboard address failed: ${msg}`);
        return fail(HTTP.internal, `could not apply the dashboard address: ${msg}`);
      }
    },
  };
}

export const rebindModule = makeRebindModule();
