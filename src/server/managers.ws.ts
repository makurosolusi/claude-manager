import { timingSafeEqual } from "node:crypto";
import type { Server, WebSocketHandler } from "bun";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { hostOf, isLoopbackRequest, requestInfo } from "./access.guard.ts";
import { createViewed } from "../voice/voice.viewed.ts";
import { ownerElsewhere } from "./desktop.remote.ts";
import { deviceOf, listDevices, onRevoke } from "./devices.store.ts";
import { hostSubscribe } from "../host/host.client.ts";
import { atOnce, type AtOnce } from "./at.once.wire.ts";
import { createBroker, type BrokerOptions } from "./browser.broker.ts";
import { createFeeds, type FeedOptions } from "./managers.hub.ts";
import { ownComputer } from "./own.computer.ts";
import { createTerms, keyboardIdOf, type TermOptions, type TermWs as Ws, type WsData } from "./managers.term.ts";
import { onBump, versions } from "./topics.ts";
import { SHELL_FRAMES, TERM_FRAMES, WS_CLOSE, type BrowserFrame, type ClientFrame, type ShellFrame, type TermFrame } from "./managers.types.ts";
import { createLinked } from "./voice.outside.linked.ts";
import { createOutside } from "./voice.outside.ts";
import { createShellFrames } from "./workspace.shells.api.ts";
import { isTunnelOrigin, isTunnelRequest, LOCAL_HOSTS, type WriteSession } from "./write.guard.ts";
import { PING_MS, windowKind } from "../windows/windows.rules.ts";
import { createWindowRecorder, type RecorderDeps } from "../windows/windows.store.ts";

export { MAX_BUFFERED_BYTES, RESUBSCRIBE_MAX_MS, RESUBSCRIBE_MIN_MS } from "./managers.hub.ts";
export type { WsData } from "./managers.term.ts";

// GET /api/managers/ws (PLAN/10 §12): hello → sub/unsub; the per-manager host feeds live in managers.hub.ts, the
// terminal ones (tsub/tunsub/tin/tresize/tkey) in managers.term.ts,
// the Workspace shell and file-watch ones (shsub/shack/shin/shresize/fsub) in workspace.shells.api.ts, browser ones in browser.broker.ts.
// Closes: 4401 no valid hello in time, 4403 device revoked, 4408 send buffer over the cap (pty frames count too).

export const HELLO_TIMEOUT_MS = 5000;
/** How often devices.json is re-read so a CLI revoke (another process) closes sockets within ~1 s. */
export const REVOKE_CHECK_MS = 1000;
/** Bumps this close together go out as one `changed` frame. */
export const CHANGED_BURST_MS = 100;
const HTTP = { badRequest: 400, unauthorized: 401, forbidden: 403 } as const;

export interface HubOptions extends FeedOptions, Omit<TermOptions, "resubscribeMs" | "resubscribeMaxMs"> {
  helloTimeoutMs?: number;
  revokeCheckMs?: number;
  /** Project id (from /api/workspace/roots) to its real folder, for `fsub`; throws for an unknown id. */
  resolveRoot?: (id: string) => string;
  browser?: BrokerOptions; // broker timings and wiring (tests inject the fake agent-browser)
  windows?: RecorderDeps & { pingMs?: number }; // the record of connected windows (tests inject a clock)
  openDashboard?: () => void; // for an outside voice key with no page open (tests inject it)
  atOnce?: Pick<AtOnce, "on">; // the sentences the app says at once (tests inject their own store)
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
  const sockets = new Set<Ws>();
  const subscribe = opts.subscribe ?? hostSubscribe;
  // The registry sends `pty.keyboard` on the chat stream too; both streams go through terms.keyboard, once per socket.
  // No test runs netstat: under `bun test` only an injected look at who watches is used.
  const viewed = process.env.NODE_ENV === "test" ? undefined : createViewed();
  const feeds = createFeeds({ ...opts, voice: { viewed, ...opts.voice }, voiceTo: () => (session.readOnly || session.token === null ? [] : sockets), subscribe: (id, onEvent, o) => subscribe(id, (ev) => (ev.type === "pty.keyboard" ? terms.keyboard(ev) : onEvent(ev)), o) });
  const { send } = feeds;
  const terms = createTerms(send, session.readOnly || session.token === null, sockets, opts);

  const broker = createBroker(send, session.readOnly || session.token === null, sockets, { terminalInput: opts.terminalInput, ...opts.browser });
  const shellFrames = createShellFrames({ send, readOnly: session.readOnly || session.token === null, sockets, resolveRoot: opts.resolveRoot, maxBuffered: opts.maxBufferedBytes });
  const silent = new WeakSet<Ws>(); // pages that did not answer a voice key
  const outside = createOutside({ off: session.readOnly || session.token === null, sockets, port, send, page: feeds.voice.page, silent, openDashboard: opts.openDashboard });
  const linked = createLinked({ sockets, port, send, page: feeds.voice.page, silent });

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

  const windows = createWindowRecorder(opts.windows);
  // A closed laptop says nothing: the pong to this ping is the sign of life, no timer in the page.
  const windowTimer = setInterval(() => {
    windows.flush();
    for (const ws of sockets) if (ws.data.hello && ws.data.window) ws.ping();
  }, opts.windows?.pingMs ?? PING_MS);

  let burst: ReturnType<typeof setTimeout> | null = null;
  const offBump = onBump(() => {
    burst ??= setTimeout(() => {
      burst = null;
      const frame = { type: "changed" as const, ...versions() };
      for (const ws of sockets) if (ws.data.hello) send(ws, frame);
    }, CHANGED_BURST_MS);
  });

  const offAtOnce = (opts.atOnce ?? atOnce).on((managerId, items) => feeds.tell(managerId, { type: "atonce", managerId, items }));

  const local = LOCAL_HOSTS.map((h) => `${h}:${port}`);
  // Read from `access` on every upgrade: the computer's addresses can change while the dashboard runs.
  const hostAllowed = (host: string) => (session.access?.hosts ?? local).includes(host);
  const originAllowed = (origin: string) => local.some((h) => origin === `http://${h}`) || (session.access?.origins.includes(origin) ?? false);

  /** Same Host/device rules as the API plus a required allowed Origin; undefined once upgraded. No CORS headers on a refusal. */
  function upgrade(req: Request, server: Server<unknown>): Response | undefined {
    if (!hostAllowed(hostOf(req)) && !isTunnelRequest(req))return fail(HTTP.forbidden, "forbidden host"); // a tunnelled page keeps its terminals
    const origin = req.headers.get("origin");
    if (!origin || !(originAllowed(origin) || isTunnelOrigin(req, origin))) return fail(HTTP.forbidden, "forbidden origin");
    const device = deviceOf(req);
    const { loopback, ip } = requestInfo(req);
    if (!loopback && !device) return fail(HTTP.unauthorized, "pair this device first");
    const by = loopback ? "loopback" : device!.id;
    const own = ownComputer(req, ip);
    const hostPort = Number(/:(\d+)$/.exec(hostOf(req))?.[1]) || undefined;
    const link = new URL(req.url).searchParams.get("link") === "keys";
    if (link && (session.readOnly || session.token === null || own !== undefined || hostPort === undefined || hostPort === port)) return fail(HTTP.forbidden, "voice keys come only through a tunnel, to a dashboard that can write");
    const window = link ? null : windowKind(req.headers.get("user-agent"), hostOf(req), device?.name);
    const here = isLoopbackRequest(req, ip, port); // not a tunnel or a proxy: those bring a page of another computer
    const data: WsData = { own, here, hostPort, link,elsewhere: ownerElsewhere(req), window, deviceId: device?.id ?? null, by, keyboard: keyboardIdOf(by), hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
    return server.upgrade(req, { data }) ? undefined : fail(HTTP.badRequest, "expected a WebSocket upgrade");
  }

  /** A laptop's voice keys: never among the pages, so it is no window and gets nothing that is meant for them. */
  function linkFrame(ws: Ws, frame: ClientFrame | null) {
    if (frame?.type === "ping") send(ws, { type: "pong" });
    else if (frame?.type === "vlink") linked.onFrame(ws, { ...frame });
  }

  const websocket: WebSocketHandler<WsData> = {
    open(ws) {
      if (!ws.data.link) sockets.add(ws);
      ws.data.helloTimer = setTimeout(() => ws.close(WS_CLOSE.badHello, "no hello"), helloTimeoutMs);
    },
    message(ws, raw) {
      if (silent.delete(ws)) linked.changed(); // it is there after all; a pong would not say so, the browser sends that without the page
      const frame = parse(raw);
      if (!ws.data.hello) {
        if (frame?.type !== "hello" || !tokenOk(frame.token, session.token)) return ws.close(WS_CLOSE.badHello, "invalid hello");
        ws.data.hello = true;
        clearTimeout(ws.data.helloTimer!);
        windows.heard(ws.data.window, true);
        send(ws, { type: "ready", you: ws.data.keyboard, own: ws.data.own });
        if (ws.data.link) return linked.join(ws, frame.page);
        if (!(session.readOnly || session.token === null)) {
          feeds.watchVoice(ws, frame.page); // after `ready`: a page that is back answers what it gets again
          linked.page(ws, true);
        }
        return send(ws, { type: "changed", ...versions() });
      }
      if (ws.data.link) return linkFrame(ws, frame);
      windows.heard(ws.data.window);
      if (!frame) return send(ws, { type: "error", error: "frames must be JSON objects with a type" });
      if (frame.type === "ping") return send(ws, { type: "pong" });
      if (frame.type === "hello") return;
      if ((TERM_FRAMES as readonly string[]).includes(frame.type)) return void terms.handle(ws, frame as TermFrame);
      if ((SHELL_FRAMES as readonly string[]).includes(frame.type)) return shellFrames.handle(ws, frame as ShellFrame);
      if (broker.handle(ws, frame)) return;
      if (frame.type === "dactive" || frame.type === "dresult") {
        if (session.readOnly || session.token === null) return; // a read-only dashboard is never driven
        return void (frame.type === "dactive" ? feeds.drive.onActive(ws, frame.visible) : feeds.drive.onResult(ws, frame.id, frame.result));
      }
      if (frame.type === "vpage" || frame.type === "vclip" || frame.type === "vask" || frame.type === "vbye") {
        if (session.readOnly || session.token === null) return; // a read-only dashboard is given no replies
        feeds.voice.onFrame(ws, frame);
        return frame.type === "vpage" ? linked.changed() : undefined;
      }
      if (frame.type === "vears") return session.readOnly || session.token === null ? undefined : feeds.ears.hand(frame.do);
      if (frame.type === "vkeyed") {
        outside.onFrame(ws, frame);
        return linked.keyed(ws, frame);
      }
      const feed = frame as Exclude<ClientFrame, ShellFrame | BrowserFrame | { type: "hello" | "ping" | "dactive" | "dresult" | "vpage" | "vclip" | "vask" | "vbye" | "vears" | "vkeyed" | "vlink" }>; // those returned above
      if (!isSafeSessionId(feed.id)) return send(ws, { type: "error", error: `${feed.type}: id must be a manager id` });
      if (feed.type === "sub" || feed.type === "subscribe") return ws.data.subs.has(feed.id) ? undefined : feeds.join(feed.id, ws);
      if (feed.type === "unsub" || feed.type === "unsubscribe") return feeds.leave(feed.id, ws);
      send(ws, { type: "error", error: `unknown frame type "${(feed as { type: string }).type}"` });
    },
    drain(ws) {
      shellFrames.catchUp(ws);
    },
    pong(ws) {
      if (ws.data.hello) windows.heard(ws.data.window);
    },
    close(ws) {
      sockets.delete(ws);
      if (ws.data.helloTimer) clearTimeout(ws.data.helloTimer);
      if (ws.data.link) return linked.leave(ws);
      outside.leave(ws);
      if (ws.data.hello) linked.page(ws, false);
      feeds.unwatchVoice(ws);
      feeds.drive.leave(ws);
      for (const id of [...ws.data.subs]) feeds.leave(id, ws);
      terms.leaveAll(ws);
      shellFrames.leaveAll(ws);
      broker.leaveAll(ws);
    },
  };

  return {
    upgrade,
    websocket,
    clients: () => sockets.size,
    broker,
    outside,
    stop() {
      outside.stop();
      linked.stop();
      offRevoke();
      offBump();
      offAtOnce();
      if (burst) clearTimeout(burst);
      clearInterval(revokeTimer);
      clearInterval(windowTimer);
      windows.flush();
      feeds.stop();
      terms.stop();
      shellFrames.stop();
      broker.stop();
    },
  };
}

export type ManagersHub = ReturnType<typeof createManagersHub>;
