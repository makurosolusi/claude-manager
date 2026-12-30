import type { ServerWebSocket } from "bun";
import { managersSettings, type TerminalInput } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall, hostStream } from "../host/host.client.ts";
import type { HostCall, HostEvent } from "../host/host.types.ts";
import { PTY_SCROLLBACK_BYTES } from "../host/pty.process.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { RESUBSCRIBE_JITTER, RESUBSCRIBE_MAX_MS, RESUBSCRIBE_MIN_MS, type WsData as HubWsData } from "./managers.hub.ts";
import type { ServerFrame, TermFrame } from "./managers.types.ts";

// Terminal frames on /api/managers/ws (v0.6.2): one host `term.subscribe` per manager, fanned out to every viewer
// (tsub/tunsub), and tin/tresize/tkey proxied to the host as `by` = the socket's keyboard identity (never the client's).

const LOOPBACK = "loopback";
const STATUS = { badRequest: 400, forbidden: 403, conflict: 409, tooMany: 429, internal: 500, unavailable: 503 } as const;
/** Largest decoded `tin` payload (a big paste is still far below it). */
export const MAX_TIN_BYTES = 64 * 1024;
export const MAX_COLS = 500;
export const MAX_ROWS = 200;
/** Input frames one socket may have waiting for the host; more are dropped with a 429 instead of piling up. */
export const MAX_INPUT_QUEUE = 64;

/**
 * Per-socket state, set at upgrade from the request: `by` ("loopback" or the device id) for audit and approvals,
 * `keyboard` (`keyboardIdOf`: `<by>#<tag>`, one per socket) for the term.* verbs; `holders` is the last `pty.keyboard` holder sent per manager.
 */
export interface WsData extends HubWsData {
  by: string;
  keyboard: string;
  /** Who this window is in plain words (windows.rules.ts); null = not the owner's window. */
  window?: string | null;
  /** The page is on this computer (own.computer.ts), for sounds only; undefined = the connection does not say. */
  own?: boolean;
  /** A paired device that is not this Mac (desktop.remote.ts): only such a socket may watch the Mac. Never sent to the page. */
  elsewhere?: boolean;
  /** The port in the Host header it connected with: a tunnelled page has another one than the dashboard. */
  hostPort?: number;
  /** Not a page: a laptop's claude-manager that sends its voice keys (voice.outside.linked.ts). */
  link?: boolean;
  tsubs: Set<string>;
  holders: Map<string, string | null>;
}

/** Each socket gets `<by>#<tag>` (`loopback#<tag>` or `<deviceId>#<tag>`), so every tab holds the keyboard on its own, even two tabs of one device. */
export const keyboardIdOf = (by: string): string => `${by}#${crypto.randomUUID().slice(0, 8)}`;
export type TermWs = ServerWebSocket<WsData>;
type Send = (ws: TermWs, frame: ServerFrame) => void;
type Keyboard = Extract<HostEvent, { type: "pty.keyboard" }>;

export interface TermOptions {
  resubscribeMs?: number;
  resubscribeMaxMs?: number;
  /** Defaults to `hostStream` / `hostCall` / config.json's `terminalInput`; injectable for tests. */
  stream?: typeof hostStream;
  call?: (req: HostCall) => Promise<unknown>;
  terminalInput?: () => TerminalInput;
}

interface Snap { data: Buffer; cols: number; rows: number; keyboard: string | null }
interface TermFeed {
  clients: Set<TermWs>;
  stop: (() => void) | null;
  retry: ReturnType<typeof setTimeout> | null;
  delay: number;
  gen: number;
  /** The host snapshot plus every chunk since, capped like the host ring: the catch-up for later viewers. */
  snap: Snap | null;
}

/** Read per input frame from a paired device (the file is tiny), so a config change applies without a restart. */
export function configTerminalInput(): TerminalInput {
  try {
    return managersSettings(loadConfigSync()).settings.terminalInput;
  } catch (err) {
    console.warn(`dashboard: read terminalInput: ${(err as Error).message}; paired devices stay view-only`);
    return LOOPBACK;
  }
}

/**
 * Why a socket may not send input to a terminal or a browser, or null; shared by both. A read-only dashboard refuses all
 * input; `by` "loopback" (this computer) may; a paired device only when the owner set the existing `terminalInput: "paired"`.
 */
export function inputRefusal(readOnly: boolean, by: string, terminalInput: () => TerminalInput = configTerminalInput): string | null {
  if (readOnly) return "dashboard is read-only (started with --read-only)";
  if (by === LOOPBACK || terminalInput() === "paired") return null;
  return 'input from paired devices is off (set terminalInput: "paired" in config.json)';
}

const statusOf = (err: unknown) =>
  err instanceof HostCallError ? err.status : err instanceof HostDownError ? STATUS.unavailable : STATUS.internal;
const isSize = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

/** Terminal feeds and actions. `sockets` = every connected socket (for `pty.keyboard`, which the chat stream carries too). */
export function createTerms(send: Send, readOnly: boolean, sockets: Iterable<TermWs>, opts: TermOptions = {}) {
  const o = {
    minMs: opts.resubscribeMs ?? RESUBSCRIBE_MIN_MS,
    maxMs: opts.resubscribeMaxMs ?? RESUBSCRIBE_MAX_MS,
    stream: opts.stream ?? hostStream,
    call: opts.call ?? ((req: HostCall) => hostCall(req)),
    terminalInput: opts.terminalInput ?? configTerminalInput,
  };
  const feeds = new Map<string, TermFeed>();
  /** Input frames of one socket run in order: each is its own host connection, and keystrokes must not overtake. */
  const queues = new WeakMap<TermWs, Promise<void>>();
  const depths = new WeakMap<TermWs, number>();
  const refuse = (ws: TermWs, id: string, status: number, error: string) => send(ws, { type: "terror", id, error, status });

  /**
   * Sends a holder change once per socket. The host sends it on both the chat and the terminal stream, which can
   * interleave, so a terminal viewer only takes the terminal stream's copy and a chat-only viewer the chat stream's.
   */
  function keyboard(ev: Keyboard, from: "chat" | "term" = "chat") {
    for (const ws of sockets) {
      const { subs, tsubs, holders } = ws.data;
      if (from === "term" ? !tsubs.has(ev.managerId) : tsubs.has(ev.managerId) || !subs.has(ev.managerId)) continue;
      if (holders.get(ev.managerId) === ev.holder) continue;
      holders.set(ev.managerId, ev.holder);
      send(ws, ev);
    }
  }

  function snapshotTo(ws: TermWs, id: string, s: Snap) {
    ws.data.holders.set(id, s.keyboard);
    send(ws, { type: "pty.snapshot", managerId: id, data: s.data.toString("base64"), cols: s.cols, rows: s.rows, keyboard: s.keyboard });
  }

  function drop(id: string) {
    const feed = feeds.get(id);
    if (!feed) return;
    feeds.delete(id);
    if (feed.retry) clearTimeout(feed.retry);
    feed.stop?.();
    for (const ws of feed.clients) ws.data.tsubs.delete(id);
  }

  function retry(id: string, feed: TermFeed, gen: number) {
    if (feeds.get(id) !== feed || feed.gen !== gen || feed.retry) return;
    feed.stop?.();
    [feed.stop, feed.snap] = [null, null];
    const wait = feed.delay * (1 + Math.random() * RESUBSCRIBE_JITTER);
    feed.delay = Math.min(feed.delay * 2, o.maxMs);
    feed.retry = setTimeout(() => {
      feed.retry = null;
      if (feeds.get(id) === feed) connect(id, feed);
    }, wait);
  }

  function onEvent(id: string, feed: TermFeed, ev: HostEvent) {
    if (ev.type === "pty.snapshot") {
      [feed.snap, feed.delay] = [{ data: Buffer.from(ev.data, "base64"), cols: ev.cols, rows: ev.rows, keyboard: ev.keyboard }, o.minMs];
      for (const ws of feed.clients) snapshotTo(ws, id, feed.snap);
    } else if (ev.type === "pty") {
      // ponytail: copies up to the 256 KiB cap per chunk; a real ring buffer if output rates make this show up.
      if (feed.snap) feed.snap.data = Buffer.concat([feed.snap.data, Buffer.from(ev.data, "base64")]).subarray(-PTY_SCROLLBACK_BYTES);
      for (const ws of feed.clients) send(ws, ev);
    } else if (ev.type === "pty.keyboard") {
      if (feed.snap) feed.snap.keyboard = ev.holder;
      keyboard(ev, "term");
    } else if (ev.type === "pty.exit") {
      for (const ws of feed.clients) send(ws, ev);
      drop(id); // the viewers re-subscribe when the manager runs a terminal again
    }
  }

  function connect(id: string, feed: TermFeed) {
    const gen = ++feed.gen;
    feed.stop = o.stream({ verb: "term.subscribe", args: { managerId: id } }, {
      onEvent: (ev) => feed.gen === gen && onEvent(id, feed, ev),
      onError(err) {
        if (feed.gen !== gen) return;
        if (err instanceof HostCallError) {
          for (const ws of feed.clients) refuse(ws, id, err.status, err.message);
          return drop(id);
        }
        if (err instanceof HostDownError) return retry(id, feed, gen);
        console.warn(`dashboard: host terminal for ${id}: ${err.message}`);
      },
      onClose: () => retry(id, feed, gen),
    });
  }

  function join(id: string, ws: TermWs) {
    if (ws.data.tsubs.has(id)) return;
    ws.data.tsubs.add(id);
    const feed = feeds.get(id);
    if (!feed) {
      const fresh: TermFeed = { clients: new Set([ws]), stop: null, retry: null, delay: o.minMs, gen: 0, snap: null };
      feeds.set(id, fresh);
      return connect(id, fresh);
    }
    feed.clients.add(ws);
    if (feed.snap) snapshotTo(ws, id, feed.snap); // else the host's own snapshot is on its way to every viewer
  }

  /** Frees the keyboard when `ws` was the last viewer with its keyboard identity on this manager and that identity holds it. */
  function releaseKeyboard(id: string, ws: TermWs, holder: string | null | undefined) {
    const by = ws.data.keyboard;
    if (holder !== by) return;
    for (const other of sockets) if (other !== ws && other.data.keyboard === by && other.data.tsubs.has(id)) return;
    o.call({ verb: "term.keyboard", args: { managerId: id, take: false, by } }).catch((err: Error) =>
      console.warn(`dashboard: release keyboard of ${id} after ${by} left: ${err.message}`),
    );
  }

  function leave(id: string, ws: TermWs) {
    const wasSubscribed = ws.data.tsubs.delete(id);
    const feed = feeds.get(id);
    const holder = feed?.snap ? feed.snap.keyboard : ws.data.holders.get(id);
    feed?.clients.delete(ws);
    if (feed && feed.clients.size === 0) drop(id);
    if (wasSubscribed) releaseKeyboard(id, ws, holder);
  }

  /** The host call for an input frame, or a 400 message. */
  function inputCall(frame: Exclude<TermFrame, { type: "tsub" | "tunsub" }>, by: string): HostCall | string {
    const managerId = frame.id;
    if (frame.type === "tin") {
      if (typeof frame.data !== "string" || !frame.data) return "tin: data must be a non-empty base64 string";
      if (Buffer.byteLength(frame.data, "base64") > MAX_TIN_BYTES) return `tin: data is over ${MAX_TIN_BYTES} bytes`;
      return { verb: "term.input", args: { managerId, data: frame.data, by } };
    }
    if (frame.type === "tresize") {
      return isSize(frame.cols, MAX_COLS) && isSize(frame.rows, MAX_ROWS)
        ? { verb: "term.resize", args: { managerId, cols: frame.cols, rows: frame.rows, by } }
        : `tresize: cols must be 1-${MAX_COLS} and rows 1-${MAX_ROWS}`;
    }
    return typeof frame.take === "boolean" ? { verb: "term.keyboard", args: { managerId, take: frame.take, by } } : "tkey: take must be a boolean";
  }

  async function input(ws: TermWs, frame: Exclude<TermFrame, { type: "tsub" | "tunsub" }>) {
    const why = inputRefusal(readOnly, ws.data.by, o.terminalInput);
    if (why) return refuse(ws, frame.id, STATUS.forbidden, why);
    const req = inputCall(frame, ws.data.keyboard);
    if (typeof req === "string") return refuse(ws, frame.id, STATUS.badRequest, req);
    try {
      const out = (await o.call(req)) as { accepted?: boolean; ok?: boolean };
      if (out.accepted === false) refuse(ws, frame.id, STATUS.conflict, "input not accepted: the terminal is busy or closed");
      if (out.ok === false) refuse(ws, frame.id, STATUS.conflict, "resize not applied: the terminal is closed");
      const snap = feeds.get(frame.id)?.snap;
      if (out.ok && snap && frame.type === "tresize") [snap.cols, snap.rows] = [frame.cols, frame.rows];
    } catch (err) {
      if (statusOf(err) === STATUS.internal) console.error(`dashboard: ${req.verb} for ${frame.id}: ${(err as Error).message}`);
      refuse(ws, frame.id, statusOf(err), (err as Error).message);
    }
  }

  /** One terminal frame from a socket that passed hello. */
  function handle(ws: TermWs, frame: TermFrame) {
    if (!isSafeSessionId(frame.id)) return refuse(ws, String(frame.id), STATUS.badRequest, `${frame.type}: id must be a manager id`);
    if (frame.type === "tsub") return join(frame.id, ws);
    if (frame.type === "tunsub") return leave(frame.id, ws);
    const depth = depths.get(ws) ?? 0;
    if (depth >= MAX_INPUT_QUEUE) return refuse(ws, frame.id, STATUS.tooMany, `too many input frames waiting (limit ${MAX_INPUT_QUEUE}); frame dropped`);
    depths.set(ws, depth + 1);
    const next = (queues.get(ws) ?? Promise.resolve()).then(() => input(ws, frame)).finally(() => depths.set(ws, (depths.get(ws) ?? 1) - 1));
    queues.set(ws, next);
    return next;
  }

  return {
    handle,
    keyboard,
    leaveAll: (ws: TermWs) => [...ws.data.tsubs].forEach((id) => leave(id, ws)),
    stop: () => [...feeds.keys()].forEach(drop),
  };
}
