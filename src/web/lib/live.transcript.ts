// Live words while the owner speaks: the browser's own speech recognition (Chrome, Safari, Edge) shows interim text in the chat box.
// It is only a preview: the server transcript (speech.client / mic.record) stays the final text. Unsupported or failing: `onFail` says why
// (live.fallback then takes over with the listening provider).

interface RecognitionResult { readonly isFinal: boolean; readonly 0: { readonly transcript: string } }
interface RecognitionEvent { readonly resultIndex: number; readonly results: ArrayLike<RecognitionResult> }
/** The part of the browser's SpeechRecognition used here (faked in tests). */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
export type RecognitionCtor = new () => Recognition;

/** Errors after which listening again is pointless (a blocked mic, no service, no network); no-speech and aborted just restart. */
const FATAL = new Set(["not-allowed", "service-not-allowed", "network", "audio-capture", "language-not-supported", "bad-grammar"]);
/** The browser ends a continuous session now and then; it is started again this many times at most. */
export const LIVE_MAX_RESTARTS = 30;

/** The browser's constructor, or null (Firefox). */
export function browserRecognition(w: unknown = typeof window === "undefined" ? undefined : window): RecognitionCtor | null {
  const o = w as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor } | undefined;
  return o?.SpeechRecognition ?? o?.webkitSpeechRecognition ?? null;
}

/** A BCP 47 tag for the owner's language setting: id → id-ID, en → en-US, a full tag as is; unset → the browser's language; else "" (the browser default). */
export function langTag(setting: string | null | undefined, browser: string | undefined = typeof navigator === "undefined" ? undefined : navigator.language): string {
  const s = setting?.trim();
  if (!s) return browser ?? "";
  const l = s.toLowerCase();
  if (l === "id" || l === "indonesian") return "id-ID";
  if (l === "en" || l === "english") return "en-US";
  return /^[a-z]{2,3}-[a-z0-9]{2,8}$/i.test(s) ? s : "";
}

export interface Live {
  /** Starts listening; `onText` gets all the words so far, and whether they are final; `onFail` once, with the reason, when the browser
   * can't listen (no recognition, it would not start, or a fatal error such as "network": a Chromium browser without Google's speech service). Never throws. */
  start(onText: (text: string, isFinal: boolean) => void, onFail?: (reason: string) => void): void;
  /** Stops; returns the words heard. Never throws. */
  stop(): string;
}

/** One live preview. With no constructor (`ctor` null) both calls do nothing. */
export function createLive({ ctor = browserRecognition(), lang = "" }: { ctor?: RecognitionCtor | null; lang?: string } = {}): Live {
  let rec: Recognition | null = null;
  let active = false;
  let before = ""; // words of earlier sessions (the browser restarted the recognition)
  let words = "";
  let restarts = 0;
  let fail: ((reason: string) => void) | undefined;
  const failed = (reason: string) => { const f = fail; fail = undefined; f?.(reason); };

  const join = (a: string, b: string) => (a && b ? `${a} ${b}` : a || b);
  function begin(emit: (text: string, isFinal: boolean) => void): void {
    if (!ctor) return;
    try {
      const r = new ctor();
      if (lang) r.lang = lang;
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        let text = "";
        for (let i = 0; i < e.results.length; i++) text = join(text, e.results[i]![0].transcript.trim());
        const last = e.results[e.results.length - 1];
        words = join(before, text);
        emit(words, !!last?.isFinal);
      };
      r.onerror = (e) => {
        if (!active || !e.error || !FATAL.has(e.error)) return;
        active = false;
        console.warn(`live transcript: the browser's speech recognition failed: ${e.error}`);
        failed(`the browser's speech recognition failed (${e.error})`);
      };
      r.onend = () => {
        if (!active || restarts >= LIVE_MAX_RESTARTS) { active = false; return; }
        restarts++;
        before = words;
        begin(emit);
      };
      rec = r;
      r.start();
    } catch (err) {
      active = false;
      const why = err instanceof Error ? err.message : String(err);
      console.warn(`live transcript: could not start: ${why}`);
      failed(`the browser's speech recognition would not start (${why})`);
    }
  }

  return {
    start(onText, onFail) {
      if (active) return;
      if (!ctor) { onFail?.("this browser has no speech recognition"); return; }
      active = true;
      fail = onFail;
      begin(onText);
    },
    stop() {
      active = false;
      fail = undefined;
      const r = rec;
      rec = null;
      if (r) {
        r.onresult = r.onerror = r.onend = null;
        try { r.stop(); } catch (err) { console.warn(`live transcript: could not stop: ${err instanceof Error ? err.message : String(err)}`); }
      }
      return words;
    },
  };
}

/** What the box takes when a clip is done: the server's text; if that failed or is empty, the live words; null when there is nothing. */
export function finalWords(server: { text: string } | { error: string }, live: string): string | null {
  const t = "text" in server ? server.text.trim() : "";
  return t || live.trim() || null;
}
