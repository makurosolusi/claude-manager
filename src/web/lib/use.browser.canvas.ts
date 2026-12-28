import { useEffect, useRef, useState, type RefObject } from "react";
import { words } from "../../lang/lang.ts";
import type { BrowserFrame, BrowserState } from "./browser.view.ts";
import type { BrowserFeed } from "./use.browser.feed.ts";

/** No new frame for this long: the page is still (or the stream stalled); the last picture stays, the chip says Idle. */
export const IDLE_MS = 3000;
/** Window for the fps and KB/s of the status chip. */
export const STATS_MS = 3000;
/** How often the status chip is re-evaluated. */
const TICK_MS = 1000;
/** Base64 carries 3 bytes in 4 characters. */
const B64_RATIO = 3 / 4;

/** A decoded frame and the page size it was taken at (clicks are mapped against w×h, not the bitmap size); `app` as its frame gave it. */
export interface Drawn { bitmap: ImageBitmap; w: number; h: number; at: number; app?: string | null }
type Decode = (data: string) => Promise<ImageBitmap>;
type Sink = (d: Drawn) => void;

/** base64 JPEG → ImageBitmap, decoded off the main thread by the browser. */
export const decodeJpeg: Decode = (data) => {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
};

/**
 * One session's decoder, shared by its tile and its stage: one decode at a time, a newer frame replaces a waiting one,
 * each drawn frame is acked (cumulative, so a replaced frame needs none). It keeps the last picture after its views leave,
 * so a view opened later shows it at once and a reconnect never blanks the canvas.
 */
export class FrameDecoder {
  last: Drawn | null = null;
  private waiting: { f: BrowserFrame; ack: (seq: number) => void } | null = null;
  private seen: BrowserFrame | null = null;
  private busy = false;
  private disposed = false;
  private readonly sinks = new Set<Sink>();
  private readonly log: { at: number; bytes: number }[] = [];

  constructor(private readonly decode: Decode = decodeJpeg, private readonly clock: () => number = Date.now) {}

  /** Draws every new picture with `sink`, starting with the last one; returns the stop function. */
  attach(sink: Sink): () => void {
    this.sinks.add(sink);
    if (this.last) sink(this.last);
    return () => void this.sinks.delete(sink);
  }

  /** A pushed frame; the same object from a second listener (tile and stage) is ignored. */
  push(f: BrowserFrame, ack: (seq: number) => void): void {
    if (f === this.seen) return;
    this.seen = f;
    this.waiting = { f, ack };
    if (!this.busy) void this.run();
  }

  /** Frames drawn per second and JPEG KB/s over the last STATS_MS. */
  stats(now: number): { fps: number; kbps: number } {
    const recent = this.log.filter((l) => now - l.at <= STATS_MS);
    const secs = STATS_MS / 1000;
    return { fps: Math.round(recent.length / secs), kbps: Math.round(recent.reduce((n, l) => n + l.bytes, 0) / 1024 / secs) };
  }

  /** Frees the last picture (the session ended). */
  dispose(): void {
    this.disposed = true;
    this.waiting = null;
    this.last?.bitmap.close();
    this.last = null;
    this.sinks.clear();
  }

  private async run(): Promise<void> {
    this.busy = true;
    while (this.waiting) {
      const { f, ack } = this.waiting;
      this.waiting = null;
      try {
        const bitmap = await this.decode(f.data);
        // Disposed while decoding: nobody keeps this picture.
        if (this.disposed) { bitmap.close(); break; }
        const prev = this.last;
        this.last = { bitmap, w: f.w, h: f.h, at: this.clock(), app: f.app };
        this.log.push({ at: this.last.at, bytes: Math.round(f.data.length * B64_RATIO) });
        while (this.log.length && this.last.at - this.log[0]!.at > STATS_MS) this.log.shift();
        for (const sink of this.sinks) sink(this.last);
        prev?.bitmap.close();
      } catch (err) {
        console.warn(`browser view: frame ${f.seq ?? "?"} of ${f.id} could not be decoded: ${(err as Error).message}`);
      }
      // Acked even when the decode failed: an unacked frame would hold the stream.
      if (typeof f.seq === "number") ack(f.seq);
    }
    this.busy = false;
  }
}

const decoders = new Map<string, FrameDecoder>();

/** The decoder of a session, made on first use. */
export function decoderFor(id: string): FrameDecoder {
  let d = decoders.get(id);
  if (!d) decoders.set(id, (d = new FrameDecoder()));
  return d;
}

/** Drops the kept pictures of sessions that are gone. */
export function forgetDecoders(live: readonly string[]): void {
  for (const [id, d] of decoders) {
    if (live.includes(id)) continue;
    d.dispose();
    decoders.delete(id);
  }
}

/** A resize of the stage area is sent once it has been still this long. */
export const RESIZE_DEBOUNCE_MS = 300;

/** Sends the stage area's size (CSS pixels) once it settles; a zero size is ignored. */
export class ResizeSender {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSent = "";

  constructor(private readonly send: (w: number, h: number) => void, private readonly wait: number = RESIZE_DEBOUNCE_MS) {}

  /** The area is now w×h; the last call within the wait wins, and an unchanged size is not sent again. */
  set(w: number, h: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const [rw, rh] = [Math.round(w), Math.round(h)];
    if (rw <= 0 || rh <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.lastSent === `${rw}x${rh}`) return;
      this.lastSent = `${rw}x${rh}`;
      this.send(rw, rh);
    }, this.wait);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** While `on` (the owner holds control), tells the page the size of `area` and again whenever it changes. */
export function useStageResize(feed: BrowserFeed | null, id: string, area: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const el = area.current;
    if (!on || !el || !feed || typeof ResizeObserver === "undefined") return;
    const sender = new ResizeSender((w, h) => void feed.resize(id, w, h));
    const watch = new ResizeObserver((entries) => {
      const r = entries[entries.length - 1]?.contentRect;
      if (r) sender.set(r.width, r.height);
    });
    watch.observe(el);
    return () => { watch.disconnect(); sender.stop(); };
  }, [feed, id, area, on]);
}

/** What the status chip says. */
export type ViewStatus = "connecting" | "live" | "idle" | "ended" | "reconnecting";
const STATUS_SAY = words(
  { connecting: "Connecting", live: "Live", idle: "Idle", ended: "Ended", reconnecting: "Reconnecting", outside: "Runs outside this chat" },
  { connecting: "Menyambung", live: "Langsung", idle: "Diam", ended: "Selesai", reconnecting: "Menyambung lagi", outside: "Berjalan di luar obrolan ini" },
);

/** A detected browser (`b-seen-N`) whose picture cannot be had still runs: it is never called "Ended". */
export const runsOutside = (status: ViewStatus, id: string): boolean => status === "ended" && /^b-seen-\d+$/.test(id);
export const viewStatusLabel = (status: ViewStatus, id: string): string => STATUS_SAY()[runsOutside(status, id) ? "outside" : status];

/** The chip's state from the socket, the stream state and when the last picture came. */
export function viewStatus(o: { connected: boolean; stream: BrowserState["stream"] | null; lastAt: number | null; now: number }): ViewStatus {
  if (!o.connected) return o.lastAt === null ? "connecting" : "reconnecting";
  if (o.stream === "ended") return "ended";
  if (o.lastAt === null) return "connecting";
  return o.now - o.lastAt > IDLE_MS ? "idle" : "live";
}

/** What a canvas view shows besides the picture. */
export interface CanvasView {
  /** Page size of the last picture (null before one): the canvas's aspect ratio and the click mapping use it. */
  size: { w: number; h: number } | null;
  status: ViewStatus;
  stats: { fps: number; kbps: number };
}

/** Draws a session's frames on `canvas` (backing size = bitmap size), acks them, and reports size and status. */
export function useBrowserCanvas(feed: BrowserFeed | null, id: string, canvas: RefObject<HTMLCanvasElement | null>, connected: boolean): CanvasView {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [stream, setStream] = useState<BrowserState["stream"] | null>(() => feed?.state(id)?.stream ?? null);
  const [now, setNow] = useState(() => Date.now());
  const lastAt = useRef<number | null>(null);
  useEffect(() => {
    const dec = decoderFor(id);
    const stop = dec.attach((d) => {
      lastAt.current = d.at;
      const c = canvas.current;
      if (c) {
        if (c.width !== d.bitmap.width || c.height !== d.bitmap.height) { c.width = d.bitmap.width; c.height = d.bitmap.height; }
        c.getContext("2d")?.drawImage(d.bitmap, 0, 0);
      }
      setSize((s) => (s && s.w === d.w && s.h === d.h ? s : { w: d.w, h: d.h }));
    });
    setStream(feed?.state(id)?.stream ?? null);
    const offFrame = feed?.on("frame", (f) => { if (f.id === id) dec.push(f, (seq) => void feed.ack(id, seq)); });
    const offState = feed?.on("state", (s) => { if (s.id === id) setStream(s.stream); });
    return () => { stop(); offFrame?.(); offState?.(); };
  }, [feed, id, canvas]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);
  return { size, status: viewStatus({ connected, stream, lastAt: lastAt.current, now }), stats: decoderFor(id).stats(now) };
}
