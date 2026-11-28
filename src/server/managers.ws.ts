import { timingSafeEqual } from "node:crypto";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { HostCallError, HostDownError, hostCall, hostSubscribe } from "../host/host.client.ts";
import type { HostEvent } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { hostOf, requestInfo } from "./access.guard.ts";
import { deviceOf, listDevices, onRevoke } from "./devices.store.ts";
import { withHealthLinks } from "./managers.service.ts";
import { WS_CLOSE, type ClientFrame, type ServerFrame } from "./managers.types.ts";
import { LOCAL_HOSTS, type WriteSession } from "./write.guard.ts";

// GET /api/managers/ws (PLAN/10 §12): hello → sub/unsub; one host subscription per manager, fanned out to every
// socket subscribed to it. Closes: 4401 no valid hello in time, 4403 device revoked, 4408 send buffer over the cap.

export const HELLO_TIMEOUT_MS = 5000;
export const MAX_BUFFERED_BYTES = 1024 * 1024;
/** How often devices.json is re-read so a CLI revoke (another process) closes sockets within ~1 s. */
export const REVOKE_CHECK_MS = 1000;
/** Delay before re-subscribing after the host connection ended (host restart). */
export const RESUBSCRIBE_MS = 1000;
const OPEN = 1;
const HTTP = { badRequest: 400, unauthorized: 401, forbidden: 403 } as const;

export interface WsData {
  deviceId: string | null;
  hello: boolean;
  subs: Set<string>;
  helloTimer: ReturnType<typeof setTimeout> | null;
}
type Ws = ServerWebSocket<WsData>;

export interface HubOptions {
  helloTimeoutMs?: number;
  maxBufferedBytes?: number;
  revokeCheckMs?: number;
  resubscribeMs?: number;
  /** Defaults to `hostSubscribe` / host `status`; injectable for tests. */
  subscribe?: typeof hostSubscribe;
  status?: (managerId: string) => Promise<{ events: unknown[] }>;
}

interface Feed {
  clients: Set<Ws>;
  stop: (() => void) | null;
  retry: ReturnType<typeof setTimeout> | null;
  /** The host snapshot arrived; later joiners need their own catch-up snapshot. */
  synced: boolean;
  /** Bumped per host connection, so callbacks of an old one are ignored. */
  gen: number;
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

/** The WebSocket hub: `upgrade` for the fetch handler, `websocket` for Bun.serve, `clients()` for the host tick. */
export function createManagersHub(session: WriteSession, port: number, opts: HubOptions = {}) {
  const o = {
    helloTimeoutMs: opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
    maxBuffered: opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES,
    resubscribeMs: opts.resubscribeMs ?? RESUBSCRIBE_MS,
    subscribe: opts.subscribe ?? hostSubscribe,
    status: opts.status ?? ((managerId: string) => hostCall<{ events: unknown[] }>({ verb: "status", args: { managerId } })),
  };
  const sockets = new Set<Ws>();
  const feeds = new Map<string, Feed>();

  function send(ws: Ws, frame: ServerFrame) {
    if (ws.readyState !== OPEN) return;
    ws.send(JSON.stringify(frame));
    if (ws.getBufferedAmount() > o.maxBuffered) ws.close(WS_CLOSE.tooSlow, `send buffer over ${o.maxBuffered} bytes; reconnect to re-sync`);
  }

  function drop(id: string) {
    const feed = feeds.get(id);
    if (!feed) return;
    feeds.delete(id);
    if (feed.retry) clearTimeout(feed.retry);
    feed.stop?.();
  }

  function retry(id: string, feed: Feed, gen: number) {
    if (feeds.get(id) !== feed || feed.gen !== gen || feed.retry) return;
    feed.stop?.();
    feed.stop = null;
    feed.synced = false;
    feed.retry = setTimeout(() => {
      feed.retry = null;
      if (feeds.get(id) === feed) connect(id, feed);
    }, o.resubscribeMs);
  }

  function connect(id: string, feed: Feed) {
    const gen = ++feed.gen;
    const onEvent = (event: HostEvent) => {
      if (feed.gen !== gen) return;
      if (event.type === "snapshot") feed.synced = true;
      const frame: ServerFrame = event.type === "health" ? { ...event, health: withHealthLinks(event.health) } : event;
      for (const ws of feed.clients) send(ws, frame);
    };
    feed.stop = o.subscribe(id, onEvent, {
      onError(err) {
        if (feed.gen !== gen) return;
        if (err instanceof HostCallError) {
          for (const ws of feed.clients) send(ws, { type: "error", managerId: id, status: err.status, error: err.message });
          for (const ws of feed.clients) ws.data.subs.delete(id);
          return drop(id);
        }
        if (err instanceof HostDownError) return retry(id, feed, gen);
        console.warn(`dashboard: host events for ${id}: ${err.message}`);
      },
      onClose: () => retry(id, feed, gen),
    });
  }

  function join(id: string, ws: Ws) {
    ws.data.subs.add(id);
    const feed = feeds.get(id);
    if (!feed) {
      const fresh: Feed = { clients: new Set([ws]), stop: null, retry: null, synced: false, gen: 0 };
      feeds.set(id, fresh);
      return connect(id, fresh);
    }
    feed.clients.add(ws);
    if (!feed.synced) return; // the host's own snapshot is on its way to every client
    // ponytail: catch-up via `status` can miss or repeat an ev sent between its reply and now; the UI dedupes by event id.
    o.status(id).then(
      (v) => send(ws, { type: "snapshot", managerId: id, events: v.events }),
      (err: Error) => send(ws, { type: "error", managerId: id, error: `snapshot for ${id}: ${err.message}` }),
    );
  }

  function leave(id: string, ws: Ws) {
    ws.data.subs.delete(id);
    const feed = feeds.get(id);
    feed?.clients.delete(ws);
    if (feed && feed.clients.size === 0) drop(id);
  }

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
      ws.data.helloTimer = setTimeout(() => ws.close(WS_CLOSE.badHello, "no hello"), o.helloTimeoutMs);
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
      if (frame.type === "sub" || frame.type === "subscribe") return ws.data.subs.has(frame.id) ? undefined : join(frame.id, ws);
      if (frame.type === "unsub" || frame.type === "unsubscribe") return leave(frame.id, ws);
      send(ws, { type: "error", error: `unknown frame type "${(frame as { type: string }).type}"` });
    },
    close(ws) {
      sockets.delete(ws);
      if (ws.data.helloTimer) clearTimeout(ws.data.helloTimer);
      for (const id of [...ws.data.subs]) leave(id, ws);
    },
  };

  return {
    upgrade,
    websocket,
    clients: () => sockets.size,
    stop() {
      offRevoke();
      clearInterval(revokeTimer);
      for (const id of [...feeds.keys()]) drop(id);
    },
  };
}

export type ManagersHub = ReturnType<typeof createManagersHub>;
