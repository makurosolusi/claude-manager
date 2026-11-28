import type { Server, WebSocketHandler } from "bun";
import { CliError } from "../cli.error.ts";
import { boundUrls, checkAccess, isLoopbackBind, type Access } from "./access.guard.ts";
import { deviceOf } from "./devices.store.ts";

type Fetch = (req: Request, server: Server<unknown>) => Response | Promise<Response>;

export interface ServeOpts {
  hostname: string;
  port: number;
  fetch: Fetch;
  routes?: Record<string, Bun.HTMLBundle | Response>;
  websocket?: WebSocketHandler<unknown>;
}

/** Bun.serve with the dashboard's fixed options; a busy port becomes a CliError. */
export function serveDashboard(opts: ServeOpts) {
  try {
    return Bun.serve({
      hostname: opts.hostname,
      port: opts.port,
      // Bun defaults to dev mode unless NODE_ENV=production, which injects the HMR client and error overlay.
      development: false,
      // Bun 1.4.2: with development:false a second server silently shares a busy port despite the documented
      // reusePort default of false; set it explicitly so EADDRINUSE still surfaces as "port in use".
      reusePort: false,
      routes: opts.routes ?? {},
      fetch: opts.fetch,
      ...(opts.websocket ? { websocket: opts.websocket } : {}),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") throw new CliError(`port ${opts.port} is in use; try --port <n>`);
    throw new Error(`start dashboard on ${opts.hostname}:${opts.port}: ${(err as Error).message}`, { cause: err });
  }
}

/** Puts the access gate (Host allowlist, paired device) in front of `inner`. Static `routes` (the SPA shell) bypass it by design. */
export function gatedFetch(inner: Fetch, access: Access): Fetch {
  return (req, server) => {
    const ip = server.requestIP(req)?.address ?? "";
    return checkAccess(req, ip, access, (r) => deviceOf(r) !== null) ?? inner(req, server);
  };
}

/** The startup lines: one URL per bound address; a non-loopback bind also says how to pair. */
export function startupLines(bind: string, port: number): string[] {
  if (isLoopbackBind(bind)) return [`dashboard: http://127.0.0.1:${port}`];
  const lines = boundUrls(bind, port).map((u) => `dashboard: ${u}${u.startsWith("http://127.") ? "" : " (LAN; phones must pair)"}`);
  return [...lines, "pair a device: claude-manager devices pair"];
}
