import { sendFrame, type FrameWs } from "./browser.frames.ts";

// Per-viewer frame pacing (browser v2 plan, ack pacing): each viewer has at most STAGE_WINDOW frames sent and not yet
// acked (`back`); while the window is full a newer frame replaces the waiting one, so a slow phone never slows the
// laptop and never builds a backlog. A lost ack cannot stall a viewer for good: after ACK_TIMEOUT_MS the window resets.

/** Frames sent to one viewer and not yet acked. */
export const STAGE_WINDOW = 2;
/** With the window full and no ack for this long, the viewer's in-flight count resets. */
export const ACK_TIMEOUT_MS = 5000;
/** A loopback stage's frame rate cap (and the most the upstream runs at). */
export const STAGE_FPS = 30;
/** A stage on a paired device or through a tunnel gets at most this many frames a second. */
export const REMOTE_STAGE_FPS = 15;
/** The upstream rate while only thumbs watch. */
export const THUMB_UPSTREAM_FPS = 2;
/** A `thumb` viewer gets at most one frame per this many ms. */
export const THUMB_INTERVAL_MS = 1000;
const MS_PER_S = 1000;

export type ViewMode = "thumb" | "stage";
/** The newest frame of a session: the broker's seq and the ready-to-send bframe JSON. */
export interface Latest {
  seq: number;
  json: string;
}

export interface PacerOpts {
  /** Not loopback: a stage is capped at REMOTE_STAGE_FPS. */
  remote: boolean;
  thumbMs: number;
  ackMs?: number;
  latest(): Latest | null;
  /** A frame was not sent because the socket is backed up. */
  onDrop(): void;
}

/** One viewer of one session: its mode and fps cap, what is in flight, and the timers that send a waiting frame. */
export class Pacer {
  private inFlight: { seq: number; at: number }[] = [];
  private sentSeq = 0;
  private lastAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private ws: FrameWs,
    public mode: ViewMode,
    public maxFps: number | null,
    private o: PacerOpts,
  ) {}

  /** Frames this viewer is sent per second at most. */
  fps(): number {
    if (this.mode === "thumb") return MS_PER_S / this.o.thumbMs;
    const cap = this.o.remote ? REMOTE_STAGE_FPS : STAGE_FPS;
    return Math.min(this.maxFps ?? cap, cap);
  }

  get pending(): number {
    return this.inFlight.length;
  }

  /** Sends the newest frame if it is newer than what this viewer got, the window has room and the rate allows; else waits. */
  offer(now = Date.now()): void {
    const f = this.o.latest();
    if (!f || f.seq <= this.sentSeq) return;
    if (this.inFlight.length >= STAGE_WINDOW) return this.armWatchdog(now);
    const wait = this.lastAt + MS_PER_S / this.fps() - now;
    if (wait > 0) {
      this.timer ??= setTimeout(() => ((this.timer = null), this.offer()), wait);
      return;
    }
    this.lastAt = now;
    if (!sendFrame(this.ws, f.json)) return this.o.onDrop();
    this.sentSeq = f.seq;
    this.inFlight.push({ seq: f.seq, at: now });
  }

  /** The viewer drew frame `seq` (cumulative: every older one is done too). */
  ack(seq: number): void {
    this.inFlight = this.inFlight.filter((s) => s.seq > seq);
    if (this.inFlight.length < STAGE_WINDOW) this.clearWatchdog();
    this.offer();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clearWatchdog();
  }

  private armWatchdog(now: number) {
    if (this.watchdog) return;
    const ms = this.o.ackMs ?? ACK_TIMEOUT_MS;
    const wait = Math.max(0, this.inFlight[0]!.at + ms - now);
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      this.inFlight = [];
      this.offer();
    }, wait);
  }

  private clearWatchdog() {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
  }
}

/** The upstream rate for a session's viewers: the most any stage asked for (capped as for that viewer), at least THUMB_UPSTREAM_FPS. */
export const upstreamFps = (viewers: Iterable<Pacer>): number =>
  Math.max(THUMB_UPSTREAM_FPS, ...[...viewers].filter((v) => v.mode === "stage").map((v) => v.fps()));
