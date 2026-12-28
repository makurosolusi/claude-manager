import type { ServerWebSocket } from "bun";
import { updateSession } from "../browser/browser.registry.ts";
import type { Runner } from "../browser/browser.runner.ts";
import { isSeenId } from "../browser/browser.seen.ts";
import { streamOff } from "../browser/browser.session.ts";
import { DESKTOP_ID } from "../desktop/desktop.types.ts";
import { openSeenUpstream } from "./browser.seen.view.ts";
import { openDesktopUpstream, type DesktopSource } from "./desktop.stream.ts";

// The upstream end of the live view: one WebSocket to a session's agent-browser stream (enabled only while someone
// watches), ack-paced at a rate the broker sets, and the backpressure check for frames on a hub socket.

/** Above this many buffered bytes on a hub socket, frames for it are dropped (the hub itself closes at 1 MiB, amendment 1). */
export const FRAME_BUFFER_LIMIT = 256 * 1024;
/** Longest wait for the upstream stream socket to open. */
export const UPSTREAM_OPEN_MS = 5000;
/** Upstream frame rate until the broker says otherwise. */
const DEFAULT_UPSTREAM_FPS = 2;
/** Agent-browser's stream size before its first status message (wave 0, S3). */
const DEFAULT_VIEWPORT = { w: 1280, h: 720 };

/** A hub socket as the broker needs it: send, buffered amount, its state. */
export type FrameWs = Pick<ServerWebSocket<unknown>, "send" | "getBufferedAmount" | "readyState">;

const OPEN = 1;
const firstLine = (r: { out: string; err: string }) => (r.err.trim() || r.out.trim() || "no output").split("\n")[0]!.slice(0, 300);

/**
 * Sends one serialized frame unless it would take the socket's buffer over `limit` (what is waiting plus this frame);
 * false when it was dropped. Never closes the socket, and keeps frames far below the hub's 1 MiB close.
 */
export function sendFrame(ws: FrameWs, json: string, limit = FRAME_BUFFER_LIMIT): boolean {
  if (ws.readyState !== OPEN || ws.getBufferedAmount() + json.length > limit) return false;
  ws.send(json);
  return true;
}

/** One open tab, as the stream's `tabs` message names it (`id` = agent-browser's stable tN). */
export interface StreamTab {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

/** One upstream frame: JPEG base64, the page size, and the stream's own seq (what an ack echoes). */
export interface UpstreamFrame {
  data: string;
  w: number;
  h: number;
  seq: number | null;
  /** The Mac only: the app whose window this shows, null for the whole display. */
  app?: string | null;
}

export interface UpstreamEvents {
  frame(f: UpstreamFrame): void;
  /** A `url` message (full URL) or a `tabs` message (the active tab's URL with it). */
  state(s: { url?: string; tabs?: StreamTab[] }): void;
  /** The stream socket ended without stop() (daemon gone, stream turned off elsewhere). */
  ended(reason: string): void;
}

export interface Upstream {
  /** Sends the messages of one input event together; false when the stream is backed up or closed (all are dropped). */
  send(msgs: Record<string, unknown>[]): boolean;
  /** Acks the stream's frame `seq`, so it sends the next one (ack pacing). */
  ack(seq: number): void;
  /** Changes the stream's frame rate cap for this connection. */
  setFps(maxFps: number): void;
  /** Closes the socket, runs `stream disable` and clears the session's streamPort. */
  stop(): Promise<void>;
}

/** The port from `stream status --json`: {"success":true,"data":{"enabled":true,"port":N,...}}. */
export function streamPortOf(out: string): number | null {
  const port = (parseStreamMsg(out) as { data?: { port?: unknown } } | null)?.data?.port;
  return typeof port === "number" && Number.isInteger(port) && port > 0 ? port : null;
}

type StreamMsg = {
  type?: string;
  data?: unknown;
  seq?: unknown;
  url?: unknown;
  tabs?: unknown;
  viewportWidth?: unknown;
  viewportHeight?: unknown;
  metadata?: { deviceWidth?: unknown; deviceHeight?: unknown } | null;
};
const positive = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
function parseStreamMsg(raw: string): StreamMsg | null {
  try {
    return JSON.parse(raw) as StreamMsg;
  } catch {
    return null; // the caller reports it
  }
}

/** The tabs of a `tabs` message, only the fields the page shows; null when it is not a list. */
export function tabsOf(raw: unknown): StreamTab[] | null {
  if (!Array.isArray(raw)) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return raw
    .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null && typeof (t as { tabId?: unknown }).tabId === "string")
    .map((t) => ({ id: str(t.tabId), title: str(t.title), url: str(t.url), active: t.active === true }));
}

/** Runs one agent-browser command for this session; throws with the command and its first output line on failure. */
async function runOk(run: Runner, id: string, args: string[]): Promise<string> {
  const r = await run(["--session", id, ...args]);
  if (r.code !== 0) throw new Error(`agent-browser ${args.join(" ")} for ${id} failed: ${firstLine(r)}`);
  return r.out;
}

/** Turns the session's stream off; throws unless it is off afterwards (already off is fine). */
async function disableStream(run: Runner, id: string): Promise<void> {
  const on = await streamOff(run, id);
  if (on !== null) throw new Error(`agent-browser stream disable for ${id} failed: ${on}`);
}

/**
 * Turns on the stream of session `id` and connects to it ack-paced at `maxFps` from the first frame (no Origin header:
 * agent-browser refuses a foreign one). The port goes into the session file while the stream is on, so the reaper can
 * tell a dead stream.
 */
export async function openUpstream(id: string, run: Runner, on: UpstreamEvents, o: { maxFps?: number; openMs?: number; desktop?: DesktopSource } = {}): Promise<Upstream> {
  // The Mac's own picture comes from the Desktop helper, not from a browser.
  if (id === DESKTOP_ID) {
    if (!o.desktop) throw new Error(`no source for the live picture ${id}`);
    return openDesktopUpstream(on, { maxFps: o.maxFps, source: o.desktop });
  }
  // A browser we only detected has no agent-browser stream: its read-only view comes straight from its own debug port.
  if (isSeenId(id)) return openSeenUpstream(id, on, { openMs: o.openMs });
  const openMs = o.openMs ?? UPSTREAM_OPEN_MS;
  await runOk(run, id, ["stream", "enable"]);
  let ws: WebSocket | null = null;
  try {
    const port = streamPortOf(await runOk(run, id, ["stream", "status", "--json"]));
    if (port === null) throw new Error(`agent-browser stream status for ${id} gave no port`);
    updateSession(id, (r) => void (r.streamPort = port));
    const sock = (ws = new WebSocket(`ws://127.0.0.1:${port}/?pacing=ack&maxFps=${o.maxFps ?? DEFAULT_UPSTREAM_FPS}`));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`stream of ${id} did not open within ${openMs} ms`)), openMs);
      sock.onopen = () => (clearTimeout(timer), resolve());
      sock.onerror = () => (clearTimeout(timer), reject(new Error(`cannot connect to the stream of ${id}`)));
    });
  } catch (err) {
    await abandon(id, run, ws, err as Error);
  }
  return wire(id, run, ws!, on);
}

/** A stream that was turned on but could not be used: close the socket, forget the port, turn it off again (amendment 2), then fail. */
async function abandon(id: string, run: Runner, ws: WebSocket | null, cause: Error): Promise<never> {
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  updateSession(id, (r) => void (r.streamPort = null));
  try {
    await disableStream(run, id);
  } catch (off) {
    throw new Error(`${cause.message}; turning the stream off again failed too: ${(off as Error).message}`);
  }
  throw cause;
}

function onMessage(id: string, m: StreamMsg, size: { w: number; h: number }, on: UpstreamEvents) {
  if (m.type === "status" && typeof m.viewportWidth === "number" && typeof m.viewportHeight === "number") Object.assign(size, { w: m.viewportWidth, h: m.viewportHeight });
  else if (m.type === "frame" && typeof m.data === "string") {
    // The real page size is in each frame's metadata (status says agent-browser's 1280x720 default even when the
    // window is 1440x813, wave 4); the stage maps clicks with it, so it wins. Status is the fallback only.
    const d = m.metadata;
    const own = d && positive(d.deviceWidth) && positive(d.deviceHeight) ? { w: d.deviceWidth as number, h: d.deviceHeight as number } : size;
    on.frame({ data: m.data, w: own.w, h: own.h, seq: Number.isInteger(m.seq) ? (m.seq as number) : null });
  } else if (m.type === "url" && typeof m.url === "string") on.state({ url: m.url });
  else if (m.type === "tabs") {
    const tabs = tabsOf(m.tabs);
    if (!tabs) return console.warn(`dashboard: stream of ${id} sent a tabs message without a list; ignored`);
    const active = tabs.find((t) => t.active);
    on.state(active ? { tabs, url: active.url } : { tabs });
  }
}

/** The open stream socket as an Upstream: frames and page state out, input, acks and rate in, stop. */
function wire(id: string, run: Runner, ws: WebSocket, on: UpstreamEvents): Upstream {
  const size = { ...DEFAULT_VIEWPORT };
  let stopping = false;
  ws.onmessage = (e) => {
    const m = parseStreamMsg(String(e.data));
    if (!m) return console.warn(`dashboard: stream of ${id} sent a message that is not JSON; ignored`);
    onMessage(id, m, size, on);
  };
  ws.onclose = (e) => {
    if (stopping) return;
    updateSession(id, (r) => void (r.streamPort = null)); // no viewer, no stream: the reaper judges the session by its daemon pid
    on.ended(`stream of ${id} closed (${e.code}${e.reason ? ` ${e.reason}` : ""})`);
  };
  const control = (m: Record<string, unknown>) => ws.readyState === OPEN && ws.send(JSON.stringify(m));
  return {
    send(msgs) {
      if (ws.readyState !== OPEN || ws.bufferedAmount > FRAME_BUFFER_LIMIT) return false;
      for (const m of msgs) ws.send(JSON.stringify(m));
      return true;
    },
    ack: (seq) => void control({ type: "ack", seq }),
    setFps: (maxFps) => void control({ type: "config", maxFps }),
    async stop() {
      stopping = true;
      ws.close();
      // The session may be closed already (its daemon gone): then there is no stream to turn off.
      if (updateSession(id, (r) => void (r.streamPort = null))) await disableStream(run, id);
    },
  };
}
