import type { RecAction, RecCut, RecEnd, RecPartQuery, RecPartRefused, RecPartResult, RecStateResult } from "../../notes/notes.rec.types.ts";
import { isRecCode } from "./rec.client.ts";

// Brings a recording to the host in order: the parts of its segments and pause, resume and finish, one request at a time. What was
// not answered stays in memory and is sent again; nothing leaves the queue before the host has it.

/** Waits before the next try; the last one repeats. */
export const RETRY_MS = [1000, 2000, 4000, 8000, 15_000] as const;
/** One failed request is not worth a warning: the next try comes a second later. */
const TELL_AFTER = 2;
/** Refusals in a row that are answered at once; more means the two sides don't agree, so wait like after an error. */
const REFUSALS_MAX = 2;

interface Part { audio: Blob; ms: number; cut?: RecCut }
interface Segment { n: number; at: number; mime: string; parts: Part[]; sent: number; closed: boolean }
type Entry = Segment | { action: RecAction };

export interface UploadDeps {
  part(q: RecPartQuery, mime: string, audio: Blob): Promise<RecPartResult>;
  act(action: RecAction): Promise<RecStateResult>;
  now(): number;
  /** Runs `fn` after `ms`; returns how to cancel it. */
  later(fn: () => void, ms: number): () => void;
  /** `waiting` or `failure` changed. */
  onChange(): void;
  /** The host has everything and the recording is finished. */
  onFinished(): void;
  /** The host ended the recording by itself or for someone else; the last `unsentMs` of it did not get in. */
  onOver(ended: RecEnd | null, unsentMs: number): void;
}

/** One segment as the recorder sees it: parts are added, the last one with where it was cut. */
export interface SegmentUpload { add(audio: Blob, ms: number, cut?: RecCut): void }
export type Uploader = ReturnType<typeof createUploader>;

export function createUploader(d: UploadDeps, firstSeg: number) {
  const queue: Entry[] = [];
  let next = firstSeg;
  let busy = false, over = false;
  let fails = 0, refusals = 0;
  let failure: unknown = null;
  let retry: { at: number; cancel: () => void } | null = null;

  const segments = () => queue.filter((e): e is Segment => "parts" in e);
  const waiting = () => segments().reduce((sum, s) => sum + s.parts.length - s.sent, 0);
  const wentThrough = () => { fails = 0; failure = null; };

  function end(ended: RecEnd | null): void {
    const unsentMs = segments().reduce((sum, s) => sum + (s.parts.at(-1)?.ms ?? 0) - (s.parts[s.sent - 1]?.ms ?? 0), 0);
    over = true;
    queue.length = 0;
    d.onOver(ended, unsentMs);
  }

  /** Follows the host's answer: go back to the part it wants, or give this segment (and those after it) the number it wants. */
  function realign(seg: Segment, r: Exclude<RecPartRefused, { why: "over" }>): void {
    if (++refusals > REFUSALS_MAX) throw new Error(`the dashboard refused segment ${seg.n} (${r.why}) ${refusals} times`);
    const { seg: n, part } = r.expect;
    if (r.why === "gap" && n === seg.n && part <= seg.parts.length) { seg.sent = part - 1; return; }
    if (part !== 1) throw new Error(`the dashboard asks for part ${part} of segment ${n}, which is not here`);
    const shift = n - seg.n;
    for (const s of segments()) s.n += shift;
    next += shift;
    seg.sent = 0; // a segment is stored under one number from its first part on
  }

  async function sendAction(action: RecAction): Promise<void> {
    try {
      await d.act(action);
    } catch (err) {
      if (!isRecCode(err, "rec-over")) throw err;
      if (action !== "finish") return end(null);
    }
    wentThrough();
    queue.shift();
    if (action === "finish") { over = true; d.onFinished(); }
  }

  async function sendPart(seg: Segment, p: Part): Promise<void> {
    const r = await d.part({ seg: seg.n, part: seg.sent + 1, at: seg.at, ms: p.ms, ...(p.cut ? { cut: p.cut } : {}) }, seg.mime, p.audio);
    if (!r.ok) return r.why === "over" ? end(null) : realign(seg, r);
    refusals = 0;
    wentThrough();
    seg.sent++;
    if (r.state !== "recording" && r.state !== "paused") end(r.ended);
  }

  async function run(): Promise<void> {
    if (busy || over) return;
    busy = true;
    retry?.cancel();
    retry = null;
    try {
      for (let head = queue[0]; head && !over; head = queue[0]) {
        if ("action" in head) await sendAction(head.action);
        else {
          const p = head.parts[head.sent];
          if (p) await sendPart(head, p);
          else if (head.closed) queue.shift();
          else break; // this segment still grows; what comes after it waits
        }
        d.onChange();
      }
    } catch (err) {
      refusals = 0;
      failure = err;
      const wait = RETRY_MS[Math.min(fails++, RETRY_MS.length - 1)]!;
      console.warn(`recording: upload failed, next try in ${wait / 1000} s`, err);
      retry = { at: d.now() + wait, cancel: d.later(() => void run(), wait) };
    } finally {
      busy = false;
      d.onChange();
    }
  }
  /** Sends now unless a wait is running; a wait that is over but whose timer the browser held back (hidden tab) counts as done. */
  const kick = () => { if (!retry || d.now() >= retry.at) void run(); };

  return {
    /** A new segment that started at `at`. */
    open(at: number, mime: string): SegmentUpload {
      const seg: Segment = { n: next++, at, mime, parts: [], sent: 0, closed: false };
      if (!over) queue.push(seg);
      return {
        add(audio, ms, cut) {
          if (over || seg.closed || (audio.size === 0 && !cut)) return;
          seg.parts.push({ audio, ms, ...(cut ? { cut } : {}) });
          seg.closed = cut !== undefined;
          kick();
        },
      };
    },
    /** Pause, resume or finish, once everything before it has arrived. */
    act(action: RecAction): void { if (!over) { queue.push({ action }); kick(); } },
    /** Doesn't wait for the next try (the connection or the tab is back). */
    retryNow(): void { void run(); },
    /** Parts the host doesn't have yet. */
    waiting,
    /** Why nothing gets through, once it failed more than once. */
    failure: (): unknown => (fails >= TELL_AFTER ? failure : null),
    close(): void { over = true; retry?.cancel(); retry = null; },
  };
}
