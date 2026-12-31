import { WS_CLOSE, type ServerFrame, type TermFrame, type VoiceFrame } from "../../server/managers.types.ts";
import type { DriveActiveFrame, DriveEvent, DriveResultFrame } from "../../host/drive.types.ts";
import { getSession, loadSession } from "./api.write.ts";
import { PAGE_ID } from "./voice.client.ts";

export const WS_PATH = "/api/managers/ws";
export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 15_000;
/** Extra random delay as a fraction of the backoff step, so many tabs don't reconnect in lockstep. */
export const BACKOFF_JITTER = 0.2;
const OPEN = 1;
/** Drawn terminal output is reported to the host in steps of at least this much, well under what it takes for caught up. */
export const DRAWN_STEP_BYTES = 32 * 1024;

/** Hidden at least this long, a page may have slept: a tab switch is shorter. */
export const WAKE_AFTER_MS = 60_000;

/** Calls `fn` when the network is back, or the page shows again after `WAKE_AFTER_MS` or more; returns the way to stop. */
export function onWake(fn: () => void, now: () => number = Date.now): () => void {
  let hiddenAt: number | null = null;
  const turned = () => {
    if (document.visibilityState === "hidden") return void (hiddenAt ??= now());
    const slept = hiddenAt !== null && now() - hiddenAt >= WAKE_AFTER_MS;
    hiddenAt = null;
    if (slept) fn();
  };
  document.addEventListener("visibilitychange", turned);
  window.addEventListener("online", fn);
  return () => {
    document.removeEventListener("visibilitychange", turned);
    window.removeEventListener("online", fn);
  };
}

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
export type SocketEvent = ServerFrame["type"] | DriveEvent["type"] | "connection" | "terror" | ShellEvent;
/** Workspace shell and file-watch frames (PLAN/plan.workspace-phase4.md, API). */
export type ShellEvent = "sh.snapshot" | "sh.size" | "sh.data" | "sh.exit" | "sh.hint" | "sh.list" | "sherror" | "fs";
/** shin/shresize: sent only while connected, never queued, like `TermSend`. */
export type ShellSend = { type: "shin"; id: string; data: string } | { type: "shresize"; id: string; cols: number; rows: number; claim?: true };
/** tin/tresize/tkey: sent only while connected, never queued (stale keystrokes must not land after a reconnect). */
export type TermSend = Exclude<TermFrame, { type: "tsub" | "tunsub" }>;
type Listener = (frame: any) => void;

/** Read at connect time, never at construction: the socket is built during render, where `location` may not exist. */
const defaultUrl = () => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${WS_PATH}`;
const defaultToken = async (fresh: boolean) => (fresh || !getSession() ? await loadSession() : getSession()!).token;

/** Live feed of /api/managers/ws: hello, reconnect with backoff, re-subscribe to every wanted id. */
export class ManagersSocket {
  private ws: SocketLike | null = null;
  private ready = false;
  private lost = false;
  /** This tab's keyboard-holder id from the last `ready` frame; null before it or from an older server. */
  you: string | null = null;
  private closed = false;
  private attempt = 0;
  private tokenRetried = false;
  private revokedSeen = false;
  private timer: unknown = null;
  private readonly ids = new Set<string>();
  /** Watched terminals and the size each was last asked for. */
  private readonly terms = new Map<string, { cols: number; rows: number }>();
  /** Watched shells, how many views want each, the size it was last resized to (null: never), and the bytes drawn but not yet reported. */
  private readonly shells = new Map<string, { views: number; size: { cols: number; rows: number } | null; drawn: number }>();
  /** Project roots whose file events are wanted, with how many views want each (the shell tab and the editor share one). */
  private readonly roots = new Map<string, number>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly o: Required<SocketOptions>;

  constructor(opts: SocketOptions = {}) {
    this.o = {
      url: opts.url ?? "",
      createSocket: opts.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike),
      getToken: opts.getToken ?? defaultToken,
      setTimer: opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      random: opts.random ?? Math.random,
    };
    void this.connect(false);
  }

  /** True between `ready` and the close of that connection. */
  get up(): boolean {
    return this.ready;
  }

  /** True while a connection that was up is lost and not back; false for one still being made for the first time. */
  get dropped(): boolean {
    return this.lost;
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

  /** Watches a manager's terminal at `cols`x`rows`; sent again after every reconnect, and again now when `fresh` (after a resume). */
  termSubscribe(id: string, cols: number, rows: number, fresh = false): void {
    const had = this.terms.has(id);
    this.terms.set(id, { cols, rows });
    if (!had || fresh) this.sendFrame({ type: "tsub", id, cols, rows });
  }

  termUnsubscribe(id: string): void {
    if (this.terms.delete(id)) this.sendFrame({ type: "tunsub", id });
  }

  /** Keystrokes, a resize or a keyboard take; false when the socket is down and the frame was dropped. */
  termSend(frame: TermSend): boolean {
    if (frame.type === "tresize" && this.terms.has(frame.id)) this.terms.set(frame.id, { cols: frame.cols, rows: frame.rows });
    return this.sendFrame(frame);
  }

  /**
   * Watches a shell (counted: each call needs its own `shUnsubscribe`); sent again after every reconnect.
   * True when this was the first take, so a snapshot is on its way.
   */
  shSubscribe(id: string): boolean {
    const had = this.shells.get(id);
    if (had) had.views++;
    else this.shells.set(id, { views: 1, size: null, drawn: 0 });
    if (!had) this.askShell(id);
    return !had;
  }

  /** The host counts anew from each `shsub`, so this side does too. */
  private askShell(id: string): void {
    const had = this.shells.get(id);
    if (had) had.drawn = 0;
    this.sendFrame({ type: "shsub", id, acks: true });
  }

  /** An xterm has drawn `bytes` of this shell: how the host knows this page keeps up. Say it once drawn, never at receipt. */
  shDrawn(id: string, bytes: number): void {
    const had = this.shells.get(id);
    if (!had || (had.drawn += bytes) < DRAWN_STEP_BYTES) return;
    this.sendFrame({ type: "shack", id, bytes: had.drawn });
    had.drawn = 0;
  }

  shUnsubscribe(id: string): void {
    const had = this.shells.get(id);
    if (!had || --had.views > 0) return;
    this.shells.delete(id);
    this.sendFrame({ type: "shunsub", id });
  }

  /**
   * Asks for the picture of a watched shell again; takes nothing. `letGo`: no view of this page has a box for it any more, so
   * its size is free for another page; only `shunsub` tells the host that.
   */
  shRefresh(id: string, letGo = false): void {
    const had = this.shells.get(id);
    if (!had) return;
    if (letGo && had.size) {
      had.size = null;
      this.sendFrame({ type: "shunsub", id });
    }
    this.askShell(id);
  }

  /** Input or a resize for a shell; false when the socket is down and the frame was dropped. */
  shSend(frame: ShellSend): boolean {
    const had = frame.type === "shresize" ? this.shells.get(frame.id) : undefined;
    if (had && frame.type === "shresize") had.size = { cols: frame.cols, rows: frame.rows };
    return this.sendFrame(frame);
  }

  /** Wants `fs` events for a project root (counted: each call needs its own `fsUnsubscribe`); sent again after every reconnect. */
  fsSubscribe(root: string): void {
    const n = this.roots.get(root) ?? 0;
    this.roots.set(root, n + 1);
    if (n === 0) this.sendFrame({ type: "fsub", root });
  }

  fsUnsubscribe(root: string): void {
    const n = this.roots.get(root);
    if (!n) return;
    if (n > 1) return void this.roots.set(root, n - 1);
    this.roots.delete(root);
    this.sendFrame({ type: "funsub", root });
  }

  /** A drive frame (T-838): this tab's visibility, or the result of a drive op; false when the socket is down and it was dropped. */
  sendDrive(frame: DriveActiveFrame | DriveResultFrame): boolean {
    return this.sendFrame(frame);
  }

  /** What this page can do with spoken replies, or how far it is with a clip; false when the socket is down (it reports anew once back). */
  sendVoice(frame: VoiceFrame): boolean {
    return this.sendFrame(frame);
  }

  /** The line is back after a loss: a wait before the next try ends now, and the backoff starts over. A try already under way goes on. */
  retryNow(): void {
    this.attempt = 0;
    if (this.closed || this.timer === null) return;
    this.o.clearTimer(this.timer);
    this.timer = null;
    void this.connect(false);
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

  private sendFrame(frame: object): boolean {
    if (!this.ready || this.ws?.readyState !== OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private async connect(freshToken: boolean): Promise<void> {
    let token: string | null;
    try {
      token = await this.o.getToken(freshToken);
    } catch (err) {
      if (this.closed) return; // nobody waits for it any more
      console.warn(`managers socket: token fetch failed: ${(err as Error).message}`);
      return this.retryLater();
    }
    if (this.closed) return;
    const ws = this.o.createSocket(this.o.url || defaultUrl());
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, page: PAGE_ID }));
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
      this.lost = false;
      this.you = frame.you ?? null; // `?? null`: an older host sends none
      this.attempt = 0;
      this.tokenRetried = false;
      for (const id of this.ids) this.sendFrame({ type: "sub", id });
      for (const [id, size] of this.terms) this.sendFrame({ type: "tsub", id, ...size });
      // fsub first: the host refuses a shell of a project this socket does not watch.
      for (const root of this.roots.keys()) this.sendFrame({ type: "fsub", root });
      for (const [id, { size }] of this.shells) {
        this.askShell(id);
        if (size) this.sendFrame({ type: "shresize", id, ...size });
      }
      this.emit("connection", { up: true });
    }
    if (frame.type === "revoked") this.revokedSeen = true; // the 4403 close that follows must not emit it again
    this.emit(frame.type, frame);
  }

  private onClose(ws: SocketLike, code: number): void {
    if (this.ws !== ws) return;
    const wasReady = this.ready;
    this.ready = false;
    this.lost ||= wasReady;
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
    // 4408 (too slow) backs off like any drop: reconnecting at once would make a slow phone loop on full snapshots.
    this.retryLater();
  }

  private retryLater(): void {
    if (this.closed) return;
    const step = Math.min(BACKOFF_BASE_MS * 2 ** this.attempt, BACKOFF_MAX_MS);
    this.attempt++;
    const delay = Math.min(step + this.o.random() * step * BACKOFF_JITTER, BACKOFF_MAX_MS);
    this.timer = this.o.setTimer(() => {
      this.timer = null;
      void this.connect(false);
    }, delay);
  }
}
