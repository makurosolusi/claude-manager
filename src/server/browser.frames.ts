import type { ServerWebSocket } from "bun";
import { updateSession } from "../browser/browser.registry.ts";
import type { Runner } from "../browser/browser.runner.ts";

// The live view's two ends: one upstream WebSocket to a session's agent-browser stream (enabled only while someone
// watches), and the per-viewer delivery of its frames on the hub socket (thumb throttle, backpressure drop).

/** A `thumb` viewer gets at most one frame per this many ms; the `stage` viewer gets every frame. */
export const THUMB_INTERVAL_MS = 1000;
/** Above this many buffered bytes on a hub socket, frames for it are dropped (the hub itself closes at 1 MiB, amendment 1). */
export const FRAME_BUFFER_LIMIT = 256 * 1024;
/** Longest wait for the upstream stream socket to open. */
export const UPSTREAM_OPEN_MS = 5000;
/** Agent-browser's stream size before its first status message (wave 0, S3). */
const DEFAULT_VIEWPORT = { w: 1280, h: 720 };

export type ViewMode = "thumb" | "stage";
/** A hub socket as the broker needs it: send, buffered amount, its state. */
export type FrameWs = Pick<ServerWebSocket<unknown>, "send" | "getBufferedAmount" | "readyState">;

const OPEN = 1;
const firstLine = (r: { out: string; err: string }) => (r.err.trim() || r.out.trim() || "no output").split("\n")[0]!.slice(0, 300);

/**
 * Sends one serialized bframe unless it would take the socket's buffer over `limit` (what is waiting plus this frame);
 * false when it was dropped. Never closes the socket, and keeps frames far below the hub's 1 MiB close.
 */
export function sendFrame(ws: FrameWs, json: string, limit = FRAME_BUFFER_LIMIT): boolean {
  if (ws.readyState !== OPEN || ws.getBufferedAmount() + json.length > limit) return false;
  ws.send(json);
  return true;
}

/** One viewer of one session: its mode, when it last got a frame, and a pending trailing thumb. */
export interface Viewer {
  mode: ViewMode;
  last: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Delivers the newest frame to one viewer. A stage gets it now; a thumb gets it if a second has passed, else once at the
 * end of that second (the frame current then), so an idle page (0 fps) still shows its last picture.
 */
export function deliver(ws: FrameWs, v: Viewer, latest: () => string | null, o: { now: number; thumbMs: number; onDrop(): void }): void {
  const push = (at: number) => {
    const json = latest();
    if (json === null) return;
    v.last = at;
    if (!sendFrame(ws, json)) o.onDrop();
  };
  if (v.mode === "stage") return push(o.now);
  const wait = v.last + o.thumbMs - o.now;
  if (wait <= 0) return push(o.now);
  if (v.timer) return;
  v.timer = setTimeout(() => {
    v.timer = null;
    push(Date.now());
  }, wait);
}

export const stopViewer = (v: Viewer) => {
  if (v.timer) clearTimeout(v.timer);
  v.timer = null;
};

export interface UpstreamEvents {
  /** A new frame as a ready-to-send bframe JSON string. */
  frame(json: string): void;
  /** The stream socket ended without stop() (daemon gone, stream turned off elsewhere). */
  ended(reason: string): void;
}

export interface Upstream {
  /** Sends the messages of one input event together; false when the stream is backed up or closed (all are dropped). */
  send(msgs: Record<string, unknown>[]): boolean;
  /** Closes the socket, runs `stream disable` and clears the session's streamPort. */
  stop(): Promise<void>;
}

/** The port from `stream status --json`: {"success":true,"data":{"enabled":true,"port":N,...}}. */
export function streamPortOf(out: string): number | null {
  const port = (parseStreamMsg(out) as { data?: { port?: unknown } } | null)?.data?.port;
  return typeof port === "number" && Number.isInteger(port) && port > 0 ? port : null;
}

type StreamMsg = { type?: string; data?: unknown; viewportWidth?: unknown; viewportHeight?: unknown; metadata?: { deviceWidth?: unknown; deviceHeight?: unknown } | null };
const positive = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
function parseStreamMsg(raw: string): StreamMsg | null {
  try {
    return JSON.parse(raw) as StreamMsg;
  } catch {
    return null; // the caller reports it
  }
}

/** Runs one agent-browser command for this session; throws with the command and its first output line on failure. */
async function runOk(run: Runner, id: string, args: string[]): Promise<string> {
  const r = await run(["--session", id, ...args]);
  if (r.code !== 0) throw new Error(`agent-browser ${args.join(" ")} for ${id} failed: ${firstLine(r)}`);
  return r.out;
}

/**
 * Turns on the stream of session `id` and connects to it (no Origin header: agent-browser refuses a foreign one).
 * The port goes into the session file while the stream is on, so the reaper can tell a dead stream.
 */
export async function openUpstream(id: string, run: Runner, on: UpstreamEvents, openMs = UPSTREAM_OPEN_MS): Promise<Upstream> {
  await runOk(run, id, ["stream", "enable"]);
  let ws: WebSocket | null = null;
  try {
    const port = streamPortOf(await runOk(run, id, ["stream", "status", "--json"]));
    if (port === null) throw new Error(`agent-browser stream status for ${id} gave no port`);
    // ponytail: no `?maxFps=` upstream; thumbs are throttled here. Add it when only thumbs watch if CPU shows up.
    updateSession(id, (r) => void (r.streamPort = port));
    const sock = (ws = new WebSocket(`ws://127.0.0.1:${port}`));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`stream of ${id} did not open within ${openMs} ms`)), openMs);
      sock.onopen = () => (clearTimeout(timer), resolve());
      sock.onerror = () => (clearTimeout(timer), reject(new Error(`cannot connect to the stream of ${id} on port ${port}`)));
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
    await runOk(run, id, ["stream", "disable"]);
  } catch (off) {
    throw new Error(`${cause.message}; turning the stream off again failed too: ${(off as Error).message}`);
  }
  throw cause;
}

/** The open stream socket as an Upstream: frames out with the viewport size, input in, stop. */
function wire(id: string, run: Runner, ws: WebSocket, on: UpstreamEvents): Upstream {
  let size = { ...DEFAULT_VIEWPORT };
  let stopping = false;
  ws.onmessage = (e) => {
    const m = parseStreamMsg(String(e.data));
    if (!m) return console.warn(`dashboard: stream of ${id} sent a message that is not JSON; ignored`);
    if (m.type === "status" && typeof m.viewportWidth === "number" && typeof m.viewportHeight === "number") size = { w: m.viewportWidth, h: m.viewportHeight };
    else if (m.type === "frame" && typeof m.data === "string") {
      // The real page size is in each frame's metadata (status says agent-browser's 1280x720 default even when the
      // window is 1440x813, wave 4); the stage maps clicks with it, so it wins. Status is the fallback only.
      const d = m.metadata;
      const own = d && positive(d.deviceWidth) && positive(d.deviceHeight) ? { w: d.deviceWidth as number, h: d.deviceHeight as number } : size;
      on.frame(JSON.stringify({ type: "bframe", id, data: m.data, w: own.w, h: own.h }));
    }
  };
  ws.onclose = (e) => {
    if (stopping) return;
    updateSession(id, (r) => void (r.streamPort = null)); // no viewer, no stream: the reaper judges the session by its daemon pid
    on.ended(`stream of ${id} closed (${e.code}${e.reason ? ` ${e.reason}` : ""})`);
  };
  return {
    send(msgs) {
      if (ws.readyState !== OPEN || ws.bufferedAmount > FRAME_BUFFER_LIMIT) return false;
      for (const m of msgs) ws.send(JSON.stringify(m));
      return true;
    },
    async stop() {
      stopping = true;
      ws.close();
      // The session may be closed already (its daemon gone): then there is no stream to turn off.
      if (updateSession(id, (r) => void (r.streamPort = null))) await runOk(run, id, ["stream", "disable"]);
    },
  };
}

/** Longest paste, in characters; each becomes one keyDown (wave 0, S3: insertText does nothing). */
export const MAX_PASTE_CHARS = 10_000;
const MOUSE_EVENTS = ["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"];
const KEY_EVENTS = ["keyDown", "keyUp", "char"];
const BUTTONS = ["left", "middle", "right", "none"];
const MAX_KEY_CHARS = 32;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const optNum = (v: unknown) => v === undefined || num(v);
const optStr = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max);

/**
 * The agent-browser stream messages for one page input event, or a 400 message. Mouse (with wheel deltaX/deltaY) and
 * key events pass through with only their known fields; a paste (`input_text`) becomes one keyDown with `text` per
 * character (unicode included).
 */
export function toUpstream(ev: unknown): Record<string, unknown>[] | string {
  const e = (typeof ev === "object" && ev !== null ? ev : {}) as Record<string, unknown>;
  if (e.type === "input_mouse") {
    if (!MOUSE_EVENTS.includes(e.eventType as string) || !num(e.x) || !num(e.y)) return `binput: a mouse event needs eventType (${MOUSE_EVENTS.join(", ")}), x and y`;
    if (e.button !== undefined && !BUTTONS.includes(e.button as string)) return `binput: button must be one of ${BUTTONS.join(", ")}`;
    if (![e.clickCount, e.deltaX, e.deltaY, e.modifiers].every(optNum)) return "binput: clickCount, deltaX, deltaY and modifiers must be numbers";
    const { eventType, x, y, button, clickCount, deltaX, deltaY, modifiers } = e;
    return [{ type: "input_mouse", eventType, x, y, button, clickCount, deltaX, deltaY, modifiers }];
  }
  if (e.type === "input_keyboard") {
    if (!KEY_EVENTS.includes(e.eventType as string) || typeof e.key !== "string" || !e.key || e.key.length > MAX_KEY_CHARS) return `binput: a key event needs eventType (${KEY_EVENTS.join(", ")}) and key`;
    if (!optStr(e.text, MAX_KEY_CHARS) || !optStr(e.code, MAX_KEY_CHARS) || !optNum(e.modifiers)) return "binput: text and code must be short strings, modifiers a number";
    const { eventType, key, code, text, modifiers } = e;
    return [{ type: "input_keyboard", eventType, key, code, text, modifiers }];
  }
  if (e.type === "input_text") {
    if (typeof e.text !== "string" || !e.text) return "binput: a paste needs non-empty text";
    const chars = [...e.text];
    if (chars.length > MAX_PASTE_CHARS) return `binput: paste is over ${MAX_PASTE_CHARS} characters`;
    return chars.map((ch) => ({ type: "input_keyboard", eventType: "keyDown", key: ch, text: ch }));
  }
  return 'binput: event.type must be "input_mouse", "input_keyboard" or "input_text"';
}
