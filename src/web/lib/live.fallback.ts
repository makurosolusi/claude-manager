import type { Live } from "@/lib/live.transcript.ts";
import { liveWordsNote, type LiveWords, type VadNow } from "@/lib/live.words.ts";

// Live words that work in any browser: the browser's own recognition first; when it is missing, fails (a Chromium browser without Google's
// speech service answers "network") or hears nothing for LIVE_FALLBACK.graceMs, the audio recorded so far is sent to the listening provider
// every LIVE_FALLBACK.everyMs and its text is the preview. One request at a time, at most LIVE_FALLBACK.max per clip, none after stop.

export const LIVE_FALLBACK = {
  /** The browser has this long to hear a word before the server takes over. */
  graceMs: 2_500,
  /** A preview of the audio so far is asked for this often (20 requests a minute at most; the final text needs one). */
  everyMs: 3_000,
  /** Previews per clip at most (each one is a small listening cost and a request from the provider's budget). */
  max: 12,
  /** MediaRecorder timeslice: chunks arrive this often, so a preview has audio to send. */
  sliceMs: 1_000,
  /** Conversation mode: the first preview is asked for this long after the owner starts speaking (never during the silence before). */
  firstMs: 1_500,
} as const;

/** What the transcribe route answers (MicResult fits). */
export type PreviewAnswer = { text: string } | { error: string; code?: string };

/** A rate-limit answer: the route's code "rate", an HTTP 429, or "rate" in the error. The previews then stop quietly (no reason line). */
export const rateLimited = (a: { error: string; code?: string }): boolean => a.code === "rate" || /\b429\b|\brate\b|rate.?limit/i.test(a.error);

/** The server preview: chunks in, `tick()` sends everything so far as one file. */
export interface ServerPreview {
  add(chunk: Blob): void;
  /** Sends the audio so far unless stopped, a request is in flight, the cap is reached or nothing new was recorded. */
  tick(): Promise<void>;
  stop(): void;
  /** Forgets the chunks (the recorder started a new file); the count of previews sent stays. */
  reset(): void;
  readonly sent: number;
}

/** `send` gets every chunk since the start joined into one Blob of `type` (the first chunk carries the file header, so it is a valid file). */
export function createServerPreview({ send, onText, onFail, type, max = LIVE_FALLBACK.max }: {
  send: (clip: Blob) => Promise<PreviewAnswer>;
  onText: (text: string) => void;
  onFail: (reason: string) => void;
  type: string;
  max?: number;
}): ServerPreview {
  const chunks: Blob[] = [];
  let sentLen = 0;
  let busy = false;
  let stopped = false;
  let sent = 0;
  return {
    add(chunk) { if (!stopped && chunk.size > 0) chunks.push(chunk); },
    async tick() {
      if (stopped || busy || sent >= max || chunks.length === 0 || chunks.length === sentLen) return;
      busy = true;
      sent++;
      sentLen = chunks.length;
      try {
        const out = await send(new Blob(chunks, { type }));
        if (stopped) return;
        if ("text" in out) { if (out.text.trim()) onText(out.text.trim()); }
        else if (rateLimited(out)) { stopped = true; console.warn(`live preview: stopped at the provider's rate limit, keeping its budget for the final text: ${out.error}`); }
        else if (out.code !== "silence") { stopped = true; onFail(out.error); } // no words yet is fine; any other refusal ends the previews
      } catch (err) {
        if (!stopped) { stopped = true; onFail(err instanceof Error ? err.message : String(err)); }
      } finally {
        busy = false;
      }
    },
    stop() { stopped = true; chunks.length = 0; },
    reset() { chunks.length = 0; sentLen = 0; },
    get sent() { return sent; },
  };
}

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: never) => void;
  setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (h: never) => void;
};
const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h),
  setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (h) => clearInterval(h),
};

/** One clip's live preview, browser first, server as the fallback. */
export interface LivePreview {
  /** A recorded chunk (MediaRecorder ondataavailable). */
  add(chunk: Blob): void;
  /** Ends both paths; returns the words shown last. Safe to call twice. */
  stop(): string;
  /** With `gated`: the owner started speaking, so the grace and the server previews may start now. */
  speech(): void;
  /** The recorder started a new file: the server preview forgets the old chunks. */
  reset(): void;
  /** After each reading of the voice detector: OpenAI's live words send audio only while the owner speaks. */
  hear(vad: VadNow): void;
  /** After `stop`: the message's final text when OpenAI's live words gave all of it, else null (the recording is written down as usual). */
  final(): Promise<string | null>;
  /** Who wrote what `final` gives. */
  readonly by: LiveWords["by"];
  /** "live" (OpenAI's), "browser", "server", or "none" (none works; `onReason` said why). */
  readonly mode: "live" | "browser" | "server" | "none";
}

/** Plain words for the mic status when no live words can show. */
export const liveReason = (why: string): string => `Live words are off for this recording: ${why}. The text still arrives when you stop.`;

/** Starts the preview: `browser` (null = none) is tried first; `server` (null = no fallback) makes the server preview, which collects
 * chunks from the start and takes over when the browser fails or hears nothing for `graceMs`. `onText` gets the words so far;
 * `onReason` gets one line when neither path works. With `gated` (conversation mode) nothing goes to the server and the grace does not
 * run until `speech()`, so silence before the owner speaks is never billed; the first server preview comes `firstMs` after it. */
export function startLivePreview({ live = null, browser, server, onText, onReason, graceMs = LIVE_FALLBACK.graceMs, everyMs = LIVE_FALLBACK.everyMs, firstMs = LIVE_FALLBACK.firstMs, gated = false, timers = realTimers }: {
  /** OpenAI's live transcription (live.words.ts), when the owner chose it: goes before both, and hands over to them when it fails. */
  live?: LiveWords | null;
  browser: Live | null;
  server: ((cb: { onText: (text: string) => void; onFail: (reason: string) => void }) => ServerPreview) | null;
  onText: (text: string) => void;
  onReason: (line: string) => void;
  graceMs?: number;
  everyMs?: number;
  firstMs?: number;
  gated?: boolean;
  timers?: Timers;
}): LivePreview {
  let mode: LivePreview["mode"] = live ? "live" : "browser";
  let words = "";
  let heard = false;
  let done = false;
  let grace: unknown = null;
  let poll: unknown = null;
  let kick: unknown = null; // gated: the wait before the first server preview
  let spoke = !gated;

  const srv = server?.({
    onText: (t) => { if (done || mode !== "server") return; words = t; onText(t); },
    onFail: (why) => {
      if (done) return;
      if (poll !== null) { timers.clearInterval(poll as never); poll = null; }
      if (kick !== null) { timers.clearTimeout(kick as never); kick = null; }
      mode = "none";
      onReason(liveReason(`the listening provider could not preview it (${why})`));
    },
  }) ?? null;

  function fallback(why: string): void {
    if (done || mode !== "browser") return;
    if (grace !== null) { timers.clearTimeout(grace as never); grace = null; }
    browser?.stop();
    if (!srv) { mode = "none"; onReason(liveReason(why)); return; }
    mode = "server";
    if (!gated) poll = timers.setInterval(() => { void srv.tick(); }, everyMs);
    else if (spoke) serverAfter(0); // the browser gave up during speech: a preview now
  }

  /** Gated: the first server preview after `ms`, then one every `everyMs`. */
  function serverAfter(ms: number): void {
    kick = timers.setTimeout(() => {
      kick = null;
      if (done || mode !== "server" || !srv) return;
      void srv.tick();
      poll = timers.setInterval(() => { void srv.tick(); }, everyMs);
    }, ms);
  }
  const startGrace = () => { grace = timers.setTimeout(() => { grace = null; if (!heard) fallback("the browser heard no words"); }, graceMs); };

  let before = ""; // OpenAI's words before it failed: the browser's recognition only hears what comes after
  const whole = (t: string) => (before && t ? `${before} ${t}` : before || t);

  function startBrowser(): void {
    if (!browser) return fallback("this browser has no speech recognition");
    browser.start((t) => {
      if (done || mode !== "browser") return;
      if (t.trim()) heard = true;
      words = whole(t);
      onText(words);
    }, (why) => fallback(why));
    if (mode === "browser" && spoke) startGrace();
  }
  if (!live) startBrowser();
  else {
    live.start((t) => { if (done) return; words = t; onText(t); }, (why) => {
      if (done) return;
      mode = "browser";
      before = words;
      const note = liveWordsNote(why);
      if (note) onReason(note);
      startBrowser();
    });
  }

  return {
    hear(vad) { if (mode === "live") live?.hear(vad); },
    final: () => live?.final() ?? Promise.resolve(null),
    get by() { return live?.by ?? "openai"; },
    add(chunk) { srv?.add(chunk); },
    speech() {
      if (done || spoke) return;
      spoke = true;
      if (mode === "browser") startGrace();
      else if (mode === "server") serverAfter(firstMs);
    },
    reset() { srv?.reset(); },
    stop() {
      if (done) return words;
      done = true;
      if (grace !== null) timers.clearTimeout(grace as never);
      if (poll !== null) timers.clearInterval(poll as never);
      if (kick !== null) timers.clearTimeout(kick as never);
      live?.stop();
      const b = browser?.stop() ?? "";
      srv?.stop();
      return mode === "browser" && b ? whole(b) : words;
    },
    get mode() { return mode; },
  };
}
