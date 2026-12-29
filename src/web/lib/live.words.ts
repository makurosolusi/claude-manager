import type { LiveWriterId } from "../../speech/speech.line.ts";
import type { LiveServerFrame } from "../../speech/speech.types.ts";
import type { LiveMiss } from "../../speech/speech.usage.ts";
import { getSession, loadSession } from "@/lib/api.write.ts";
import type { Vad } from "@/lib/conversation.vad.ts";
import { relayedLive } from "@/lib/live.options.ts";
import { EARLY_KEEP_MS, PCM_RATE, tapOf, type Tap } from "@/lib/live.words.tap.ts";

// The owner's words while he speaks, written through our own host (src/server/speech.live.ts) by this computer, or by OpenAI's live
// transcription or his own server's (Custom) when he chose it (speech.live). Only speech is sent: the voice detector opens and closes the gate, with a moment of the audio before
// it, so the first word is whole and a quiet room costs nothing. The connection opens with the first speech; the host ends it
// after a minute of quiet or ten minutes, and the next speech opens a new one.
//
// The final text: either the live words are the whole message or they are not used at all, never a mix. They are used only when
// every second of speech sent in this recording came back in a final text (the host says how many bytes each one covers) and no
// speech was missed. Otherwise the recording goes to the listening provider as always, so nothing is lost and nothing comes twice.
// In a dictation the connection opens with the microphone instead, and the two race at Stop (dictationWords, firstWhole).

export const LIVE_WORDS_PATH = "/api/speech/live";
export const LIVE_WORDS = {
  /** Audio sent from before the detector's start of speech. */
  preRollMs: 300,
  /** Quiet this long after speech closes the gate. */
  hangMs: 600,
  /** Unsent audio kept, for a speech start noticed late (a hidden tab ticks once a second). */
  keepMs: 3_000,
  /** The host must be ready within this; meanwhile the audio waits here. */
  openMs: 10_000,
  /** The wait for the last final text once the recording is over. */
  finalMs: 4_000,
  /** Dictation: after this much of that wait the clip is sent too, and the first whole answer is the text (firstWhole). */
  headStartMs: 400,
  /** After a failure the usual way is taken straight away for this long. */
  restMs: 60_000,
} as const;
/** Audio waiting for the connection, at most (a little over openMs of speech). */
const WAIT_MAX_BYTES = PCM_RATE * 2 * 15;

/** What the voice detector says after each reading. */
export type VadNow = Pick<Vad, "quiet" | "segments">;
export interface LiveWords {
  /** `onText` gets all the words so far; `onFail` once, when live words can't go on (stop and final still work); its reason is empty when there is nothing to tell the owner. */
  start(onText: (text: string) => void, onFail: (why: string) => void): void;
  /** After each reading of the voice detector: opens or closes the gate. */
  hear(vad: VadNow): void;
  /** The recording is over: no more audio. Returns the words so far. */
  stop(): string;
  /** After `stop`: the whole final text, or null when the recording must be written down the usual way. */
  final(): Promise<string | null>;
  /** After `stop`: why no whole final text can come any more, or null while one may. */
  miss(): LiveMiss | null;
  /** The final text is not wanted any more: the line closes. */
  cancel(): void;
  /** Who writes the words: as the settings say, then as the host says once it is ready. */
  readonly by: LiveWriterId;
}
/** The part of WebSocket used here (faked in tests). */
export interface LiveWire {
  binaryType: string;
  readonly bufferedAmount: number;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
}

let restUntil = 0;
let said = ""; // the reason shown last: not shown again until live words worked in between
/** Forgets the last failure (a test starts, or the owner changed the settings). */
export const resetLiveWords = (): void => { restUntil = 0; said = ""; };
/** The note for a failure, or null when there is no reason to tell or the owner was just told the same. */
export function liveWordsNote(why: string): string | null {
  if (!why || why === said) return null;
  said = why;
  return `Live words are off: ${why}. Talking goes on the usual way.`;
}

const openWire = (): LiveWire => new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${LIVE_WORDS_PATH}`) as unknown as LiveWire;
const pageToken = async (): Promise<string> => (getSession() ?? (await loadSession()))?.token ?? "";
const join = (parts: readonly string[]): string => parts.map((p) => p.trim()).filter(Boolean).join(" ");

/** With `atOnce` (dictation) the line opens at `start`, and all speech since the tap opened counts, also what came before `start`. */
export function createLiveWords({ tap, writer = "openai", wire = openWire, token = pageToken, atOnce = false }: { tap: Tap; writer?: LiveWriterId; wire?: () => LiveWire; token?: () => Promise<string>; atOnce?: boolean }): LiveWords {
  const keepMs = atOnce ? EARLY_KEEP_MS : LIVE_WORDS.keepMs;
  let begun = !atOnce; // the first speech was taken from its start
  let onText: (text: string) => void = () => {};
  let onFail: (why: string) => void = () => {};
  let mic: { close(): void } | null = null;
  let since = Infinity; // the tap gives audio from here on
  let kept: { at: number; pcm: Uint8Array<ArrayBuffer> }[] = []; // unsent audio, newest last
  let open = false; // the gate
  let ws: LiveWire | null = null;
  let ready = false;
  let by = writer;
  let waiting: Uint8Array<ArrayBuffer>[] = [];
  let waitingBytes = 0;
  let sent = 0, covered = 0; // bytes of speech: given to the connection, and written down in a final text
  let missed = false; // speech this module did not get
  let stopped = false, failed = false;
  let late = false; // stopped before the line was ready
  let opening: ReturnType<typeof setTimeout> | null = null;
  const finals: string[] = [];
  let part = ""; // the words since the last final text
  let settle: ((text: string | null) => void) | null = null;
  const result = new Promise<string | null>((r) => { settle = r; });
  const words = () => join([...finals, part]);

  function drop(): void {
    if (opening) clearTimeout(opening);
    opening = null;
    const w = ws;
    ws = null;
    ready = false;
    if (w) { w.onopen = w.onmessage = w.onclose = null; w.close(); }
  }
  function done(text: string | null): void {
    settle?.(text);
    settle = null;
    drop();
  }
  function fail(why: string): void {
    if (failed) return;
    failed = true;
    console.warn(`[live words] ${why}`);
    if (!stopped) restUntil = Date.now() + LIVE_WORDS.restMs;
    mic?.close();
    mic = null;
    done(null);
    if (!stopped) onFail(by === "local" ? "" : why); // the owner never turned this computer's words on, so he isn't told they are off
  }
  /** After `stop`: is everything written down? */
  function check(): void {
    if (stopped && !failed && settle && (missed || covered >= sent)) done(missed ? null : join(finals) || null);
  }

  function frame(f: LiveServerFrame): void {
    if (f.type === "ready") {
      if (opening) clearTimeout(opening);
      opening = null;
      ready = true;
      by = f.by ?? by;
      said = "";
      for (const pcm of waiting) ws?.send(pcm);
      waiting = [];
      waitingBytes = 0;
      if (stopped) ws?.send(JSON.stringify({ type: "commit" }));
    } else if (f.type === "delta" || f.type === "words") {
      part = f.type === "words" ? f.text : part + f.text;
      if (!stopped) onText(words());
    }
    else if (f.type === "final") {
      if (!f.text.trim()) missed = true; // speech with no words: the listening provider decides what it was
      finals.push(f.text);
      covered += f.bytes;
      part = "";
      if (!stopped) onText(words());
      check();
    } else if (f.code === "idle" || f.code === "max") {
      drop(); // a normal end: the next speech opens a new one
      if (covered < sent) { missed = true; sent = covered; }
      check();
    } else fail(f.why);
  }

  function connect(): void {
    const w = (ws = wire());
    opening = setTimeout(() => fail("the connection took too long"), LIVE_WORDS.openMs);
    w.binaryType = "arraybuffer";
    w.onopen = () => {
      token().then((t) => { if (ws === w) w.send(JSON.stringify({ type: "hello", token: t })); }, (err: unknown) => fail(err instanceof Error ? err.message : String(err)));
    };
    w.onmessage = (e) => {
      let f: LiveServerFrame;
      try { f = JSON.parse(String(e.data)) as LiveServerFrame; } catch { return fail("the dashboard sent something unreadable"); }
      frame(f);
    };
    w.onclose = () => fail("the connection to the dashboard dropped");
  }

  function connected(): boolean {
    try {
      if (!ws) connect();
      return true;
    } catch (err) {
      fail(`the connection could not open (${err instanceof Error ? err.message : String(err)})`);
      return false;
    }
  }

  function send(pcm: Uint8Array<ArrayBuffer>): void {
    sent += pcm.byteLength;
    if (!connected()) return;
    if (ready) {
      ws!.send(pcm);
      if (ws!.bufferedAmount > WAIT_MAX_BYTES) fail("the connection to the dashboard is too slow");
    } else {
      waiting.push(pcm);
      waitingBytes += pcm.byteLength;
      if (waitingBytes > WAIT_MAX_BYTES) fail("the connection took too long");
    }
  }

  return {
    start(text, failure) {
      onText = text;
      onFail = failure;
      if (atOnce && !connected()) return;
      tap((pcm, at) => {
        if (failed) return;
        if (open) return send(pcm);
        const now = at ?? Date.now();
        kept.push({ at: now, pcm });
        while (kept[0] && kept[0].at < now - keepMs) kept.shift();
      }).then(
        (m) => { if (stopped || failed) m.close(); else { mic = m; since = m.since ?? Date.now(); } },
        (err: unknown) => fail(err instanceof Error ? err.message : String(err)),
      );
    },
    hear(vad) {
      if (stopped || failed) return;
      const now = Date.now();
      const quiet = vad.quiet(now);
      const speaking = quiet !== null && quiet < LIVE_WORDS.hangMs;
      if (!begun && since === Infinity) return; // the tap is still opening
      // Dictation: the first speech is taken from its start, also when it is over already (a short word while the line was being asked for).
      const first = begun ? undefined : vad.segments()[0];
      if (speaking === open && !first) return;
      open = speaking;
      if (first) begun = true;
      else if (!speaking) return;
      const spoke = first?.from ?? vad.segments().at(-1)?.from ?? now;
      const from = spoke - LIVE_WORDS.preRollMs;
      // Speech older than what is kept (the owner talked before the mic was tapped, or was noticed too late) can't be sent any more.
      if ((first ? spoke : from) < since || from < now - keepMs) missed = true;
      const late = kept.filter((k) => k.at > from);
      kept = [];
      for (const k of late) { if (failed) return; send(k.pcm); }
    },
    stop() {
      if (stopped) return words();
      mic?.close(); // gives its last frame
      mic = null;
      stopped = true;
      if (failed) return words();
      if (atOnce && !ready && (!sent || covered < sent)) { // the clip is written down sooner than this line would be
        late = true;
        done(null);
        return words();
      }
      if (sent === 0) missed = true; // nothing was heard here
      if (!missed && ready && covered < sent) ws?.send(JSON.stringify({ type: "commit" }));
      const wait = setTimeout(() => fail("the final text took too long"), LIVE_WORDS.finalMs);
      void result.then(() => clearTimeout(wait));
      check();
      return words();
    },
    final: () => result,
    miss: () => (failed ? "none" : late ? "not-ready" : missed ? "missed-start" : null),
    cancel: () => done(null),
    get by() { return by; },
  };
}

let writer: LiveWriterId | null = null; // who the settings named last
/** Someone other than the browser writes the live words (`only`: that one and nobody else), and they did not fail just now. */
export async function liveWordsWanted(only?: LiveWriterId): Promise<boolean> {
  writer = await relayedLive();
  return writer !== null && (!only || writer === only) && Date.now() >= restUntil;
}
/** Live words on the open mic's node, after `liveWordsWanted` said yes. */
export const liveWordsOn = (source: AudioNode): LiveWords => createLiveWords({ tap: tapOf(source), writer: writer ?? undefined });
/** The same for a dictation, on a tap that opened with the microphone: the line opens now, not at the first word. */
export const dictationWords = (tap: Tap): LiveWords => createLiveWords({ tap, writer: writer ?? undefined, atOnce: true });

/** A dictation's text after Stop: the live words' final text, or what `upload` makes of the clip. The clip goes at once when no final text
 *  can come (`miss` says why), else after a head start; then the first whole answer wins and the other is stopped. */
export async function firstWhole<T>({ words, miss, upload, whole, headStartMs = LIVE_WORDS.headStartMs }: {
  words: Pick<LiveWords, "final" | "cancel"> | null; miss: LiveMiss | null;
  upload: (why: LiveMiss, signal: AbortSignal) => Promise<T>; whole: (answer: T) => boolean; headStartMs?: number;
}): Promise<{ text: string } | { clip: T }> {
  const clip = new AbortController();
  if (!words || miss) {
    words?.cancel();
    return { clip: await upload(miss ?? "none", clip.signal) };
  }
  const final = words.final();
  const early = await Promise.race([final, new Promise<undefined>((r) => setTimeout(r, headStartMs))]);
  if (early) return { text: early };
  if (early === null) return { clip: await upload("none", clip.signal) };
  const sent = upload("timeout", clip.signal);
  const first = await Promise.race([final, sent.then((a) => (whole(a) ? { clip: a } : null))]);
  if (first && typeof first !== "string") { words.cancel(); return first; }
  const text = first ?? (await final); // one of the two had nothing: the other decides
  if (!text) return { clip: await sent };
  clip.abort();
  return { text };
}
