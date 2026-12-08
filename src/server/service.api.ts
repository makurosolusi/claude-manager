import { CliError, REASON_STATUS } from "../cli.error.ts";
import { defaultDeps, serviceOp, serviceStatus, type ServiceDeps, type ServiceOp } from "../service/service.manager.ts";
import { RESTART_EXIT_CODE } from "../service/service.units.ts";
import type { ApiModule } from "./api.routes.ts";
import { maskDeep } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET /api/service and POST /api/service/{install,uninstall,restart}: service mode from the dashboard (service.manager.ts).

export const SERVICE_PATH = "/api/service";
const WRITE_OPS: readonly ServiceOp[] = ["install", "uninstall", "restart"];
const HTTP = { notFound: 404, internal: 500 } as const;
/** Lets the restart answer flush before the supervised process exits. */
const EXIT_DELAY_MS = 300;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const opOf = (p: string) => WRITE_OPS.find((op) => clean(p) === `${SERVICE_PATH}/${op}`);
const fail = (status: number, error: string) => Response.json({ error }, { status });

function errorResponse(err: unknown, what: string): Response {
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
  console.error(`dashboard: service ${what} failed: ${(err as Error)?.message ?? String(err)}`);
  return fail(HTTP.internal, `service ${what}: ${(err as Error)?.message ?? String(err)}`);
}

/**
 * `deps` and `exit` are injectable for tests. A restart of the dashboard the supervisor runs answers first, then exits
 * with RESTART_EXIT_CODE so the supervisor starts it again; install and uninstall there hand their supervisor calls to a
 * detached shell (service.manager.ts), so they also answer before this process goes away.
 */
export function makeServiceModule(deps: () => ServiceDeps = () => defaultDeps(true), exit: (code: number) => void = (c) => process.exit(c)): ApiModule {
  return {
    matches: (p) => clean(p) === SERVICE_PATH || opOf(p) !== undefined,
    isWrite: (method, p) => method === "POST" && opOf(p) !== undefined,
    read: async (_db, url) => {
      if (clean(url.pathname) !== SERVICE_PATH) return fail(HTTP.notFound, `unknown endpoint ${url.pathname}`);
      try {
        return Response.json(maskDeep(await serviceStatus(deps())), { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, "status");
      }
    },
    write: async (req, _db, pathname, session, port) => {
      const op = opOf(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: op !== undefined });
      if (!checked.ok) return checked.res;
      const d = deps();
      try {
        if (op === "restart" && d.supervised) {
          const status = await serviceStatus(d);
          setTimeout(() => exit(RESTART_EXIT_CODE), EXIT_DELAY_MS);
          return Response.json(maskDeep({ ...status, running: true }));
        }
        return Response.json(maskDeep(await serviceOp(op!, port, d)));
      } catch (err) {
        return errorResponse(err, op!);
      }
    },
  };
}

export const serviceModule = makeServiceModule();
