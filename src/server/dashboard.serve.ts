import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { CliError } from "../cli.error.ts";
import { boundUrls, checkAccess, isLoopbackBind, type Access } from "./access.guard.ts";
import { gzipJson } from "./api.gzip.ts";
import { isHeadless } from "../machine/machine.headless.ts";
import { tunnelHint } from "./dashboard.reach.ts";
import type { ShellRoute } from "./app.shell.ts";
import { deviceOf, wasPaired } from "./devices.store.ts";
import type { WsData } from "./managers.ws.ts";
import type { LiveData } from "./speech.live.ts";

/** A fetch handler; `undefined` only after a WebSocket upgrade. */
type Fetch<R = Response | Promise<Response>> = (req: Request, server: Server<unknown>) => R;

export interface ServeOpts {
  hostname: string;
  port: number;
  fetch: Fetch<Response | undefined | Promise<Response>>;
  routes?: Record<string, Bun.HTMLBundle | Response | ShellRoute>;
  websocket: WebSocketHandler<WsData>;
  /** The live transcription socket (speech.live.ts), next to the managers' one. */
  live?: WebSocketHandler<LiveData>;
}

/** Bun takes one handler for every socket: each goes to the one whose upgrade made it. */
function bothSockets(managers: WebSocketHandler<WsData>, live: WebSocketHandler<LiveData>): WebSocketHandler<WsData | LiveData> {
  type Any = ServerWebSocket<WsData | LiveData>;
  const isLive = (ws: Any): ws is ServerWebSocket<LiveData> => "live" in ws.data;
  return {
    open: (ws) => (isLive(ws) ? live.open?.(ws) : managers.open?.(ws as ServerWebSocket<WsData>)),
    message: (ws, raw) => (isLive(ws) ? live.message?.(ws, raw as never) : managers.message?.(ws as ServerWebSocket<WsData>, raw as never)),
    close: (ws, code, why) => (isLive(ws) ? live.close?.(ws, code, why) : managers.close?.(ws as ServerWebSocket<WsData>, code, why)),
    drain: (ws) => (isLive(ws) ? live.drain?.(ws) : managers.drain?.(ws as ServerWebSocket<WsData>)),
    pong: (ws, data) => (isLive(ws) ? undefined : managers.pong?.(ws as ServerWebSocket<WsData>, data)),
  };
}

/**
 * Seconds a connection may sit quiet before Bun closes it (the most Bun allows). Bun's default is 10, and a stalled, paused or backgrounded
 * browser download is quiet for longer, so a big file was cut mid-body (curl exit 18 at ~25 of 118 MB). Set per request with
 * `server.timeout(req, n)` this did not hold for a file body (a 15 s freeze still cut it, in 3 of 5 runs), only the server-wide option did.
 * A client quiet for longer than this is cut too; a download link outlives that (files.download.ts) so the browser's retry resumes.
 */
export const DASHBOARD_IDLE_S = 255;

/** `inner` with its larger JSON answers compressed (api.gzip.ts). */
function compressed(inner: ServeOpts["fetch"]): Fetch<Promise<Response | undefined>> {
  return async (req, server) => {
    const res = await inner(req, server);
    return res && gzipJson(req, res);
  };
}

/** Bun.serve with the dashboard's fixed options; a busy port becomes a CliError. */
export function serveDashboard(opts: ServeOpts) {
  try {
    return Bun.serve<WsData | LiveData>({
      hostname: opts.hostname,
      port: opts.port,
      // Bun defaults to dev mode unless NODE_ENV=production, which injects the HMR client and error overlay.
      development: false,
      // Bun 1.4.2: with development:false a second server silently shares a busy port despite the documented
      // reusePort default of false; set it explicitly so EADDRINUSE still surfaces as "port in use".
      reusePort: false,
      idleTimeout: DASHBOARD_IDLE_S,
      routes: opts.routes ?? {},
      fetch: compressed(opts.fetch),
      websocket: opts.live ? bothSockets(opts.websocket, opts.live) : (opts.websocket as WebSocketHandler<WsData | LiveData>),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") throw new CliError(`port ${opts.port} is in use; try --port <n>`);
    throw new Error(`start dashboard on ${opts.hostname}:${opts.port}: ${(err as Error).message}`, { cause: err });
  }
}

/** Puts the access gate (Host allowlist, paired device) in front of `inner`. Bun answers `routes` before this runs, so "/" brings its own gate (app.shell.ts). */
export function gatedFetch<R>(inner: Fetch<R>, access: Access): Fetch<R | Response> {
  return (req, server) => {
    const ip = server.requestIP(req)?.address ?? "";
    return checkAccess(req, ip, access, (r) => deviceOf(r) !== null, wasPaired) ?? inner(req, server);
  };
}

/** The startup lines: one URL per bound address; a non-loopback bind also says how to pair; in an ssh session, how to reach it from the laptop. */
export function startupLines(bind: string, port: number, env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const ssh = env.SSH_CONNECTION && isHeadless(platform, env) ? tunnelHint(port, env) : [];
  if (isLoopbackBind(bind)) return [`dashboard: http://127.0.0.1:${port}`, ...ssh];
  const lines = boundUrls(bind, port).map((u) => `dashboard: ${u}${u.startsWith("http://127.") ? "" : " (LAN; phones must pair)"}`);
  return [...lines, "pair a device: claude-manager devices pair", ...ssh];
}
