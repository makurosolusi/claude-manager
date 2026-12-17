import { useEffect, useState, type RefObject } from "react";
import { WS_CLOSE } from "../../server/managers.types.ts";
import { getSession, loadSession } from "./api.write.ts";
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, WS_PATH, type SocketLike } from "./managers.socket.ts";
import type { StepRow } from "../../server/browser.steps.ts";
import type { BrowserChooserMsg, BrowserClip, BrowserDialogMsg, BrowserDownloadsMsg, BrowserError, BrowserFrame, BrowserNavResult, BrowserOpResult, BrowserSession, BrowserState, NavAction, StageInput, TabAction, ViewMode } from "./browser.view.ts";

const OPEN = 1;
/** How long a copy waits for the page's text before it gives up. */
export const COPY_WAIT_MS = 5000;

/** Frame rate asked per view: the stage wants smooth motion (the server caps paired devices lower), a thumbnail one picture a second. */
export const MAX_FPS: Record<ViewMode, number> = { stage: 30, thumb: 1 };

/** One `bstep`: new ledger rows of a watched session, at position `from`; `reset` says to load the list again. */
export interface BrowserStepFrame { id: string; from: number; rows: StepRow[]; reset?: true }

interface Events { frame: BrowserFrame; state: BrowserState; sessions: BrowserSession[]; steps: BrowserStepFrame; error: BrowserError; navres: BrowserNavResult; clip: BrowserClip; dialog: BrowserDialogMsg; chooser: BrowserChooserMsg; downloads: BrowserDownloadsMsg; opres: BrowserOpResult; connection: boolean }
type Listener<K extends keyof Events> = (value: Events[K]) => void;

export interface FeedOptions {
  /** Tests pass a fake socket (and a url, there is no `location`). */
  url?: string;
  createSocket?: (url: string) => SocketLike;
  getToken?: (fresh: boolean) => Promise<string | null>;
}

/** A subscribe at a mode's frame rate; every v2 viewer acks what it draws (`back`). */
const bsub = (id: string, w: Want) => ({ type: "bsub", id, mode: w.mode, maxFps: w.fps });
/** What a viewer asked for a session: a mode and its frame rate. */
interface Want { mode: ViewMode; fps: number }

const defaultUrl = () => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${WS_PATH}`;
const defaultToken = async (fresh: boolean) => (fresh || !getSession() ? await loadSession() : getSession()!).token;

/**
 * The Browser page's own connection to the dashboard hub (the shared managers socket has no browser frames):
 * hello, `bsub`/`bunsub` per watched session, pushed `bevent`/`bframe`/`berror`, reconnect with backoff and re-subscribe.
 */
export class BrowserFeed {
  private ws: SocketLike | null = null;
  private ready = false;
  private closed = false;
  private attempt = 0;
  private tokenRetried = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly wanted = new Map<string, Want>();
  private readonly listeners: { [K in keyof Events]: Set<Listener<K>> } = { frame: new Set(), state: new Set(), sessions: new Set(), steps: new Set(), error: new Set(), navres: new Set(), clip: new Set(), dialog: new Set(), chooser: new Set(), downloads: new Set(), opres: new Set(), connection: new Set() };
  private readonly states = new Map<string, BrowserState>();
  /** True while the dashboard socket is up and said ready. */
  get connected(): boolean { return this.ready; }

  constructor(private readonly o: FeedOptions = {}) { void this.connect(false); }

  /** Listens to one kind of push; returns the stop function. */
  on<K extends keyof Events>(kind: K, cb: Listener<K>): () => void {
    this.listeners[kind].add(cb);
    return () => void this.listeners[kind].delete(cb);
  }

  /** Watches a session at `mode` (at `fps` frames a second, the mode's own rate by default); asking again with another mode or rate switches it. */
  subscribe(id: string, mode: ViewMode, fps: number = MAX_FPS[mode]): void {
    const have = this.wanted.get(id);
    if (have?.mode === mode && have.fps === fps) return;
    const want = { mode, fps };
    this.wanted.set(id, want);
    this.send(bsub(id, want));
  }

  unsubscribe(id: string): void {
    if (this.wanted.delete(id)) this.send({ type: "bunsub", id });
  }

  /** The viewer drew frame `seq` of a session (cumulative): the server sends the next ones. */
  ack(id: string, seq: number): boolean { return this.send({ type: "back", id, seq }); }

  /** The last `bstate` of a session, or null before one arrived. */
  state(id: string): BrowserState | null { return this.states.get(id) ?? null; }

  /** Owner input for a session; false when the socket is down (keystrokes are never queued). */
  input(id: string, event: StageInput): boolean { return this.send({ type: "binput", id, event }); }

  /** Back, forward, reload or go to `url` (goto only); the answer comes as a `navres` event. False when the socket is down. */
  nav(id: string, action: NavAction, url?: string): boolean { return this.send(action === "goto" ? { type: "bnav", id, action, url } : { type: "bnav", id, action }); }

  /** Show, open or close a tab of a session; the new tab list comes back in `bstate`. False when the socket is down. */
  tab(id: string, action: TabAction, tab?: string): boolean { return this.send(tab ? { type: "btab", id, action, tab } : { type: "btab", id, action }); }

  /** Asks for the page's selected text; resolves with the `bclip` text, rejects when the page refuses, the socket is down or nothing comes in COPY_WAIT_MS. */
  copy(id: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const stops: (() => void)[] = [];
      const timer = setTimeout(() => done(() => reject(new Error("The page did not answer."))), COPY_WAIT_MS);
      const done = (fin: () => void) => { clearTimeout(timer); stops.forEach((s) => s()); fin(); };
      stops.push(
        this.on("clip", (c) => { if (c.id === id) done(() => resolve(c.text)); }),
        this.on("opres", (r) => { if (r.id === id && r.op === "copy" && !r.ok) done(() => reject(new Error(r.error || "The page would not copy."))); }),
      );
      if (!this.send({ type: "bcopy", id })) done(() => reject(new Error("Not connected.")));
    });
  }

  /** Answers the page's open dialog: OK (true) or Cancel (false), with the typed text for a prompt. */
  dialog(id: string, accept: boolean, text?: string): boolean { return this.send(text === undefined ? { type: "bdialog", id, accept } : { type: "bdialog", id, accept, text }); }

  /** Gives up the page's open file chooser (the page gets no files). */
  cancelChooser(id: string): boolean { return this.send({ type: "bchooser", id, cancel: true }); }

  /** Asks the page to fit a window of w×h CSS pixels. */
  resize(id: string, w: number, h: number): boolean { return this.send({ type: "bresize", id, w, h }); }

  /** Take over (true) or hand back (false). */
  control(id: string, take: boolean): boolean { return this.send({ type: "bcontrol", id, take }); }

  close(): void {
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.ws?.close();
  }

  private emit<K extends keyof Events>(kind: K, value: Events[K]): void {
    for (const cb of this.listeners[kind]) cb(value);
  }

  private send(frame: object): boolean {
    if (!this.ready || this.ws?.readyState !== OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  private async connect(fresh: boolean): Promise<void> {
    let token: string | null;
    try {
      token = await (this.o.getToken ?? defaultToken)(fresh);
    } catch (err) {
      if (this.closed) return;
      console.warn(`browser feed: token fetch failed: ${(err as Error).message}`);
      return this.retryLater();
    }
    if (this.closed) return;
    const ws = (this.o.createSocket ?? ((u) => new WebSocket(u) as unknown as SocketLike))(this.o.url ?? defaultUrl());
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token }));
    ws.onmessage = (ev) => this.onFrame(ev.data);
    ws.onclose = (ev) => this.onClose(ws, ev.code);
  }

  private onFrame(raw: unknown): void {
    let f: { type?: string } & Record<string, unknown>;
    try {
      f = JSON.parse(String(raw)) as typeof f;
    } catch (err) {
      console.warn(`browser feed: dropped a non-JSON frame: ${(err as Error).message}`);
      return;
    }
    if (f.type === "ready") {
      this.ready = true;
      this.attempt = 0;
      this.tokenRetried = false;
      for (const [id, want] of this.wanted) this.send(bsub(id, want));
      this.emit("connection", true);
    } else if (f.type === "bframe") this.emit("frame", f as unknown as BrowserFrame);
    else if (f.type === "bstate" && typeof f.id === "string") {
      const s = f as unknown as BrowserState;
      this.states.set(s.id, s);
      this.emit("state", s);
    }
    else if (f.type === "bevent" && Array.isArray(f.sessions)) this.emit("sessions", f.sessions as BrowserSession[]);
    else if (f.type === "bstep" && typeof f.id === "string" && Array.isArray(f.rows)) this.emit("steps", f as unknown as BrowserStepFrame);
    else if (f.type === "bnavres" && typeof f.id === "string") this.emit("navres", f as unknown as BrowserNavResult);
    else if (f.type === "bclip" && typeof f.id === "string" && typeof f.text === "string") this.emit("clip", f as unknown as BrowserClip);
    else if (f.type === "bdialog" && typeof f.id === "string") this.emit("dialog", f as unknown as BrowserDialogMsg);
    else if (f.type === "bchooser" && typeof f.id === "string") this.emit("chooser", f as unknown as BrowserChooserMsg);
    else if (f.type === "bdownloads" && typeof f.id === "string" && typeof f.count === "number") this.emit("downloads", f as unknown as BrowserDownloadsMsg);
    else if (f.type === "bopres" && typeof f.id === "string") this.emit("opres", f as unknown as BrowserOpResult);
    else if (f.type === "berror") this.emit("error", f as unknown as BrowserError);
  }

  private onClose(ws: SocketLike, code: number): void {
    if (this.ws !== ws) return;
    const wasReady = this.ready;
    this.ready = false;
    if (wasReady) this.emit("connection", false);
    if (this.closed || code === WS_CLOSE.revoked) return; // a removed device does not reconnect
    if (code === WS_CLOSE.badHello && !this.tokenRetried) {
      this.tokenRetried = true;
      return void this.connect(true);
    }
    this.retryLater();
  }

  private retryLater(): void {
    if (this.closed) return;
    const delay = Math.min(BACKOFF_BASE_MS * 2 ** this.attempt++, BACKOFF_MAX_MS);
    this.timer = setTimeout(() => void this.connect(false), delay);
  }
}

/** What the page shows from the feed. */
export interface BrowserFeedState {
  feed: BrowserFeed | null;
  /** Latest pushed sessions; null until the first push (the page shows the GET list meanwhile). */
  sessions: BrowserSession[] | null;
  connected: boolean;
  /** Latest refusal from the server, until the next push replaces it or `clearError` runs. */
  error: BrowserError | null;
  clearError: () => void;
}

/** One feed per page mount, closed on unmount. Opens only in an effect, so a static render opens no socket; `enabled` false keeps it closed (the Workspace panel until the owner watches an agent). */
export function useBrowserFeed(create: () => BrowserFeed = () => new BrowserFeed(), enabled = true): BrowserFeedState {
  const [feed, setFeed] = useState<BrowserFeed | null>(null);
  const [sessions, setSessions] = useState<BrowserSession[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<BrowserError | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const f = create();
    const stops = [f.on("sessions", setSessions), f.on("connection", setConnected), f.on("error", setError)];
    setFeed(f);
    return () => { stops.forEach((s) => s()); f.close(); setFeed(null); setConnected(false); setSessions(null); };
  }, [enabled]);
  return { feed, sessions, connected, error, clearError: () => setError(null) };
}

/** True while the element is on screen and the tab is visible; hidden tiles unsubscribe so the server stops its upstream stream. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(true);
  const [shown, setShown] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  useEffect(() => {
    const on = () => setShown(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return inView && shown;
}
