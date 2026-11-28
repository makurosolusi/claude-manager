import { timingSafeEqual } from "node:crypto";
import type { Server, WebSocketHandler } from "bun";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { hostOf, requestInfo } from "./access.guard.ts";
import { deviceOf, listDevices, onRevoke } from "./devices.store.ts";
import { createFeeds, type FeedOptions, type Ws, type WsData } from "./managers.hub.ts";
import { WS_CLOSE, type ClientFrame } from "./managers.types.ts";
import { LOCAL_HOSTS, type WriteSession } from "./write.guard.ts";

export { MAX_BUFFERED_BYTES, RESUBSCRIBE_MAX_MS, RESUBSCRIBE_MIN_MS, type WsData } from "./managers.hub.ts";

// GET /api/managers/ws (PLAN/10 §12): hello → sub/unsub; the per-manager host feeds live in managers.hub.ts.
// Closes: 4401 no valid hello in time, 4403 device revoked, 4408 send buffer over the cap.

export const HELLO_TIMEOUT_MS = 5000;
/** How often devices.json is re-read so a CLI revoke (another process) closes sockets within ~1 s. */
export const REVOKE_CHECK_MS = 1000;
const HTTP = { badRequest: 400, unauthorized: 401, forbidden: 403 } as const;

export interface HubOptions extends FeedOptions {
  helloTimeoutMs?: number;
  revokeCheckMs?: number;
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

function tokenOk(given: unknown, token: string | null): boolean {
  if (token === null) return true; // read-only dashboard: nothing to protect beyond the Origin + device checks
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(token)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function parse(raw: string | Buffer): ClientFrame | null {
  try {
    const v = JSON.parse(String(raw)) as ClientFrame;
    return typeof v === "object" && v !== null && typeof v.type === "string" ? v : null;
  } catch {
    return null; // a non-JSON frame is a protocol error, answered by the caller
  }
}

/** The WebSocket hub: `upgrade` for the fetch handler, `websocket` for Bun.serve, `clients()` for the connected socket count. */
export function createManagersHub(session: WriteSession, port: number, opts: HubOptions = {}) {
  const helloTimeoutMs = opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const feeds = createFeeds(opts);
  const { send } = feeds;
  const sockets = new Set<Ws>();

  const offRevoke = onRevoke((deviceId) => {
    for (const ws of sockets) {
      if (ws.data.deviceId !== deviceId) continue;
      send(ws, { type: "revoked" });
      ws.close(WS_CLOSE.revoked, "device revoked");
    }
  });
  // load() inside listDevices fires onRevoke for devices that vanished from the file (a CLI `devices revoke`).
  const revokeTimer = setInterval(() => {
    if (![...sockets].some((ws) => ws.data.deviceId)) return;
    try {
      listDevices();
    } catch (err) {
      console.warn(`dashboard: re-read devices for revokes: ${(err as Error).message}`);
    }
  }, opts.revokeCheckMs ?? REVOKE_CHECK_MS);

  const hosts = session.access?.hosts ?? LOCAL_HOSTS.map((h) => `${h}:${port}`);
  const origins = new Set([...LOCAL_HOSTS.map((h) => `http://${h}:${port}`), ...(session.access?.origins ?? [])]);

  /** Same Host/device rules as the API plus a required allowed Origin; undefined once upgraded. No CORS headers on a refusal. */
  function upgrade(req: Request, server: Server<unknown>): Response | undefined {
    if (!hosts.includes(hostOf(req))) return fail(HTTP.forbidden, "forbidden host");
    const origin = req.headers.get("origin");
    if (!origin || !origins.has(origin)) return fail(HTTP.forbidden, "forbidden origin");
    const device = deviceOf(req);
    if (!requestInfo(req).loopback && !device) return fail(HTTP.unauthorized, "pair this device first");
    const data: WsData = { deviceId: device?.id ?? null, hello: false, subs: new Set(), helloTimer: null };
    return server.upgrade(req, { data }) ? undefined : fail(HTTP.badRequest, "expected a WebSocket upgrade");
  }

  const websocket: WebSocketHandler<WsData> = {
    open(ws) {
      sockets.add(ws);
      ws.data.helloTimer = setTimeout(() => ws.close(WS_CLOSE.badHello, "no hello"), helloTimeoutMs);
    },
    message(ws, raw) {
      const frame = parse(raw);
      if (!ws.data.hello) {
        if (frame?.type !== "hello" || !tokenOk(frame.token, session.token)) return ws.close(WS_CLOSE.badHello, "invalid hello");
        ws.data.hello = true;
        clearTimeout(ws.data.helloTimer!);
        return send(ws, { type: "ready" });
      }
      if (!frame) return send(ws, { type: "error", error: "frames must be JSON objects with a type" });
      if (frame.type === "ping") return send(ws, { type: "pong" });
      if (frame.type === "hello") return;
      if (!isSafeSessionId(frame.id)) return send(ws, { type: "error", error: `${frame.type}: id must be a manager id` });
      if (frame.type === "sub" || frame.type === "subscribe") return ws.data.subs.has(frame.id) ? undefined : feeds.join(frame.id, ws);
      if (frame.type === "unsub" || frame.type === "unsubscribe") return feeds.leave(frame.id, ws);
      send(ws, { type: "error", error: `unknown frame type "${(frame as { type: string }).type}"` });
    },
    close(ws) {
      sockets.delete(ws);
      if (ws.data.helloTimer) clearTimeout(ws.data.helloTimer);
      for (const id of [...ws.data.subs]) feeds.leave(id, ws);
    },
  };

  return {
    upgrade,
    websocket,
    clients: () => sockets.size,
    stop() {
      offRevoke();
      clearInterval(revokeTimer);
      feeds.stop();
    },
  };
}

export type ManagersHub = ReturnType<typeof createManagersHub>;
