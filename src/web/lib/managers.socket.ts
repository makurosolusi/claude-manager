import { WS_CLOSE, type ServerFrame } from "../../server/managers.types.ts";
import { getSession, loadSession } from "./api.write.ts";

export const WS_PATH = "/api/managers/ws";
export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 15_000;
/** Extra random delay as a fraction of the backoff step, so many tabs don't reconnect in lockstep. */
export const BACKOFF_JITTER = 0.2;
const OPEN = 1;

/** The slice of the browser WebSocket this uses; tests pass a fake. */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
}

export interface SocketOptions {
  url?: string;
  createSocket?: (url: string) => SocketLike;
  /** Token for `hello`; `fresh` asks for a new one after a 4401. */
  getToken?: (fresh: boolean) => Promise<string | null>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  random?: () => number;
}

/** Frame types plus `connection` (`{ up }`); `revoked` also fires when the socket closes with 4403. */
export type SocketEvent = ServerFrame["type"] | "connection";
type Listener = (frame: any) => void;

const defaultUrl = () => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${WS_PATH}`;
const defaultToken = async (fresh: boolean) => (fresh || !getSession() ? await loadSession() : getSession()!).token;

/** Live feed of /api/managers/ws: hello, reconnect with backoff, re-subscribe to every wanted id. */
export class ManagersSocket {
  private ws: SocketLike | null = null;
  private ready = false;
  private closed = false;
  private attempt = 0;
  private tokenRetried = false;
  private revokedSeen = false;
  private timer: unknown = null;
  private readonly ids = new Set<string>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly o: Required<SocketOptions>;

  constructor(opts: SocketOptions = {}) {
    this.o = {
      url: opts.url ?? defaultUrl(),
      createSocket: opts.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike),
      getToken: opts.getToken ?? defaultToken,
      setTimer: opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      random: opts.random ?? Math.random,
    };
    void this.connect(false);
  }

  /** Subscribes `cb` to a frame type; returns the unsubscribe function. */
  on(event: SocketEvent, cb: Listener): () => void {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    this.listeners.set(event, set.add(cb));
    return () => void set.delete(cb);
  }

  subscribe(id: string): void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.sendFrame({ type: "sub", id });
  }

  unsubscribe(id: string): void {
    if (this.ids.delete(id)) this.sendFrame({ type: "unsub", id });
  }

  /** Stops for good: no reconnect. */
  close(): void {
    this.closed = true;
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.ws?.close();
  }

  private emit(event: SocketEvent, frame: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) cb(frame);
  }

  private sendFrame(frame: object): void {
    if (this.ready && this.ws?.readyState === OPEN) this.ws.send(JSON.stringify(frame));
  }

  private async connect(freshToken: boolean): Promise<void> {
    let token: string | null;
    try {
      token = await this.o.getToken(freshToken);
    } catch (err) {
      console.warn(`managers socket: token fetch failed: ${(err as Error).message}`);
      return this.retryLater();
    }
    if (this.closed) return;
    const ws = this.o.createSocket(this.o.url);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token }));
    ws.onmessage = (ev) => this.onFrame(ev.data);
    ws.onclose = (ev) => this.onClose(ws, ev.code);
  }

  private onFrame(raw: unknown): void {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(String(raw)) as ServerFrame;
    } catch (err) {
      console.warn(`managers socket: dropped a non-JSON frame: ${(err as Error).message}`);
      return;
    }
    if (frame.type === "ready") {
      this.ready = true;
      this.attempt = 0;
      this.tokenRetried = false;
      for (const id of this.ids) this.sendFrame({ type: "sub", id });
      this.emit("connection", { up: true });
    }
    if (frame.type === "revoked") this.revokedSeen = true; // the 4403 close that follows must not emit it again
    this.emit(frame.type, frame);
  }

  private onClose(ws: SocketLike, code: number): void {
    if (this.ws !== ws) return;
    const wasReady = this.ready;
    this.ready = false;
    if (wasReady) this.emit("connection", { up: false });
    if (this.closed) return;
    if (code === WS_CLOSE.revoked) {
      this.closed = true; // no reconnect: this device was removed
      return this.revokedSeen ? undefined : this.emit("revoked", { type: "revoked" });
    }
    if (code === WS_CLOSE.badHello && !this.tokenRetried) {
      this.tokenRetried = true;
      return void this.connect(true);
    }
    if (code === WS_CLOSE.tooSlow) return void this.connect(false); // the re-subscribe on ready brings a fresh snapshot
    this.retryLater();
  }

  private retryLater(): void {
    if (this.closed) return;
    const step = Math.min(BACKOFF_BASE_MS * 2 ** this.attempt, BACKOFF_MAX_MS);
    this.attempt++;
    const delay = Math.min(step + this.o.random() * step * BACKOFF_JITTER, BACKOFF_MAX_MS);
    this.timer = this.o.setTimer(() => void this.connect(false), delay);
  }
}
