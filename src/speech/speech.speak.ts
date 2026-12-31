import { synthesize, TTS_INPUT_MAX, TtsError,type TtsConfig, type TtsErrorCode, type TtsOptions } from "../voice/voice.tts.ts";
import { LOCAL_BASE, localHere } from "./local/local.here.ts";
import { type LocalFiles, localFiles, notHereYet } from "./local/local.ready.ts";
import { SpeechHealth } from "./speech.health.ts";
import { NO_KEY } from "./speech.http.ts";
import { SAY } from "./speech.listen.ts";
import { localSpeaker, localVoice } from "./speech.local.ts";
import type { MacVoice } from "./speech.mac.ts";
import type { SpeechFail, SpeechModel, UsageRow } from "./speech.types.ts";
import { spokenWords } from "./speech.words.ts";

// Speaking: text to audio by this computer and nobody else. The voice built into macOS stands in while the speaking files are
// still on their way, or when the engine fails. Usage rows keep the character count, never the text.

const LANG_NAMES = new Intl.DisplayNames(["en"], { type: "language" });

export interface SpeakDeps {
  health?: SpeechHealth;
  now?: () => number;
  log?: (line: string) => void;
  /** Records a usage row (appendUsage); a failure is logged, speaking goes on. */
  usage?: (row: UsageRow) => void | Promise<void>;
  /** The machine's own voice (speech.mac.ts); no usage row. */
  builtIn?: MacVoice | null;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}

/** This computer was asked to speak while its files are still on their way: nothing is at fault. */
export class FilesComing extends TtsError {
  constructor(why: string) {
    super("server", why);
    this.message = why; // a whole sentence for the owner
  }
}
/** No voice on this computer speaks that language: nothing is broken. */
export class CantSpeakLang extends TtsError {
  constructor(lang: string) {
    super("server", "no voice for the language");
    this.message = cantSpeak(lang); // a whole sentence for the owner
  }
}
/** `err`, or `FilesComing` when this computer failed because its files are not here yet. */
export const orFilesComing = (err: TtsError, files: LocalFiles, lang: string): TtsError =>
  ((err.code === "server" || err.code === "timeout") && !files.here("speak", lang) ? new FilesComing(notHereYet("speak", files.state("speak", lang))) : err);

/** What one call says of the voice: its saved name and the language of the text. */
export type SpeakAs = Pick<TtsConfig, "voice" | "lang">;
/** The call to this computer's own engine; a voice it doesn't have reads as its first. */
export const localTts = (m: SpeechModel, as: SpeakAs): TtsConfig => ({ baseUrl: LOCAL_BASE, model: m.id, voice: localVoice(as.voice), lang: as.lang, token: NO_KEY, format: "wav" });

export interface SpeakChain {
  /** The audio of `input`; throws a `TtsError` when this computer can't speak it. */
  speak(as: SpeakAs, input: string, o?: TtsOptions): Promise<Uint8Array<ArrayBuffer>>;
  /** The plain note of the last speak (the machine's voice stands in); null when all is fine. */
  notice(): string | null;
}

const FAIL_OF: Readonly<Record<TtsErrorCode, SpeechFail>> = { auth: "auth", rate: "rate", billing: "billing", input: "input", server: "server", format: "server", network: "network", timeout: "timeout" };
const langName = (lang: string) => (/^[a-z]{2,3}$/.test(lang) ? LANG_NAMES.of(lang) : "that language");

/** Why this computer's own engine can't speak `lang`. */
export const cantSpeak = (lang: string): string => (localHere() ? `This computer can't speak ${langName(lang)} yet.` : SAY.cantHere);

/** A speaker with its own health (one per host). */
export function speakChain(d: SpeakDeps): SpeakChain {
  const now = d.now ?? Date.now;
  const health = d.health ?? new SpeechHealth(now);
  const files = d.files ?? localFiles;
  let note: string | null = null;

  const record = async (row: Omit<UsageRow, "at" | "role" | "id" | "usd">) => {
    try {
      await d.usage?.({ at: new Date(now()).toISOString(), id: "local", role: "speak", usd: 0, ...row });
    } catch (err) {
      d.log?.(`speech: usage row not written: ${(err as Error).message}`);
    }
  };

  /** This computer's own engine. Throws `TtsError`, `FilesComing` while its files are missing. */
  async function byEngine(m: SpeechModel, as: SpeakAs, input: string, said: string, missing: boolean, o: TtsOptions): Promise<Uint8Array<ArrayBuffer>> {
    const started = now();
    try {
      const audio = await synthesize(localTts(m, as), said, o);
      health.ok("local");
      await record({ ok: true, chars: input.length, ms: now() - started, model: m.id });
      return audio;
    } catch (err) {
      if (!(err instanceof TtsError) || o.signal?.aborted) throw err;
      const e = missing ? orFilesComing(err, files, as.lang) : err;
      if (e instanceof FilesComing) {
        d.log?.("speech: speak: the files of this computer are not here yet");
        throw e;
      }
      const cls = FAIL_OF[e.code];
      const until = health.fail("local", cls, { retryAfterS: e.retryAfterS });
      await record({ ok: false, cls, ...(until !== null ? { until: new Date(until).toISOString() } : {}), model: m.id });
      d.log?.(`speech: speak failed (${cls}): ${e.message}${until !== null ? `; paused until ${new Date(until).toISOString()}` : ""}`);
      throw e;
    }
  }

  return {
    async speak(as, input, o = {}) {
      // The voice knows letters only; counts and limits stay on the written text. The text goes as written when nothing is
      // left to say, or when the words grew so long that their end could be cut off.
      const words = spokenWords(input, as.lang || "en");
      const said = words.trim() && words.length <= TTS_INPUT_MAX ? words : input;
      const mac = d.builtIn ?? null;
      const m = localHere() ? localSpeaker(as.lang || "en") : undefined;
      const tooLong = m?.maxChars !== undefined && input.length > m.maxChars;
      const missing = !!m && !files.here("speak", as.lang);
      if (missing) files.fetch("speak", as.lang, d.log);
      const lacks = mac ? await mac.lacks(as.lang) : true;
      // While the files are missing or the engine rests after failures, a machine voice of that language is quicker than asking.
      const skip = !lacks && (missing || health.view("local", "").status !== "ready");
      let failed: TtsError | null = !localHere() ? new TtsError("server", SAY.cantHere)
        : !m ? new CantSpeakLang(as.lang)
        : tooLong ? new TtsError("input", `this computer speaks at most ${m.maxChars} characters at a time`) : null;
      if (m && !tooLong && !skip) {
        try {
          const audio = await byEngine(m, as, input, said, missing, o);
          note = null;
          return audio;
        } catch (err) {
          if (!(err instanceof TtsError) || o.signal?.aborted) throw err;
          failed = err;
        }
      }
      if (mac) {
        try {
          const audio = await mac.speak(said, as.lang, o);
          const resting = m && !tooLong && !missing ? "This computer's own voice is not answering; the built-in voice of macOS speaks meanwhile." : null;
          note = [resting, lacks ? `This Mac has no ${langName(as.lang)} voice; its default voice reads instead.` : null].filter(Boolean).join(" ") || null;
          return audio;
        } catch (err) {
          if (!(err instanceof TtsError) || o.signal?.aborted) throw err;
          d.log?.(`speech: ${err.message}`);
          // A Mac voice that was there and failed is a real failure, also for a language the engine lacks.
          failed = !failed || failed instanceof CantSpeakLang ? err : failed;
        }
      }
      note = null;
      throw failed ?? new TtsError("server", "this computer could not speak");
    },
    notice: () => note,
  };
}
