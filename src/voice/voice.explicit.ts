import type { OneshotRun } from "../claude/claude.oneshot.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import type { ClipStore } from "./voice.clips.ts";
import { ADDRESS_PROBLEM_TEXT, NO_ADDRESS_TEXT, noAddress, type VoiceSettings } from "./voice.config.ts";
import { ReplyFloor } from "./voice.floor.ts";
import type { PresenceFacts } from "./voice.presence.ts";
import { openReplyStream, type ReplyOptions, type ReplyStream } from "./voice.reply.stream.ts";
import { cleanForSpeech } from "./voice.speech.ts";
import { speakConfig } from "../speech/speech.openai.ts";
import { listVoiceInfo, synthesize, TtsError, type TtsConfig, type TtsOptions } from "./voice.tts.ts";
import type { Timings } from "./voice.timing.ts";
import type { SamplesResult, SpeakResult, VoiceInfo, VoiceLang, VoiceRoute, VoiceSample, VoiceScope } from "./voice.types.ts";

export { REPLY_PARALLEL, REPLY_STREAM_MAX_CHARS, type ReplyOptions, type ReplyStream } from "./voice.reply.stream.ts";

// Speech the owner asked for: the Settings test and preview, "speak this now", numbered voice samples and spoken replies
// (voice.reply.stream.ts). It skips the notice rules (away only, quiet hours, the hourly setting) but keeps its own host-wide cap.

/** Spoken-on-request clips per hour across the host (a constant, not a setting). Guards against loops; a conversation speaks every turn. */
export const EXPLICIT_PER_HOUR = 120;
/** Longest text `speak` reads out. */
export const SPEAK_MAX_CHARS = 1000;
/** One samples call per this long; at most this many voices in it. */
export const SAMPLES_GAP_MS = 30_000;
export const SAMPLES_MAX = 10;
const HOUR_MS = 3_600_000;
export const NO_KEY_WHY = "add the speech key in Settings › Voice › Manager voice";
const NOWHERE_WHY = "no open dashboard tab or this computer can play sound right now";
/** Samples, streamed replies and the replies mode are dashboard only; a Telegram conversation gets voice notes instead. */
export const NO_TELEGRAM_WHY = "this works only in the dashboard; in Telegram, send a voice note and the answer is spoken, or press Listen under a long answer";
const CAP_WHY = "the hourly limit for spoken replies is reached";

const TEST_SPEECH: Record<VoiceLang, string> = { id: "Ini tes suara manajer. Kalau kamu mendengar ini, suaranya berfungsi.", en: "This is a manager voice test. If you hear this, it works." };
const PREVIEW_SPEECH: Record<VoiceLang, string> = { id: "Halo, ini suara manajer kamu.", en: "Hello, this is your manager's voice." };
const GENDER_WORD: Record<VoiceLang, Record<"female" | "male", string>> = { id: { female: "perempuan", male: "laki-laki" }, en: { female: "female", male: "male" } };
const sampleSpeech = (n: number, g: VoiceInfo["gender"], lang: VoiceLang) =>
  lang === "id" ? `Ini suara nomor ${n}${g ? `, ${GENDER_WORD.id[g]}` : ""}. ${PREVIEW_SPEECH.id}` : `This is voice number ${n}${g ? `, ${GENDER_WORD.en[g]}` : ""}. ${PREVIEW_SPEECH.en}`;
/** The gender a request names ("contoh suara perempuan", "male voices"); the rest of the text picks nothing. */
export function genderOfMatch(match: string | undefined): VoiceInfo["gender"] {
  const t = (match ?? "").toLowerCase();
  if (/\b(?:perempuan|wanita|cewek|cewe|female|woman|women|girl)\b/.test(t)) return "female";
  if (/\b(?:laki|laki-laki|pria|cowok|cowo|male|man|men|boy)\b/.test(t)) return "male";
  return null;
}

/** Where a test can be sent: a named place, or `here` = make a clip and hand its id back for the asking tab to play. */
export type VoiceTestWhere = "computer" | "browser" | "here";
export interface VoiceTestResult { ok: boolean; ms: number; error?: string; kind?: string; id?: string }
type Where = Exclude<VoiceRoute, "text">;
export interface DeliverOptions {
  /** The clip goes to this callback (the asking tab plays it) instead of every tab. */
  onClip?: (id: string) => void;
  /** false keeps the delivery out of the notices' hourly cap (`maxPerHour`). Default true. */
  count?: boolean;
  /** The manager the clip answers; sent with the browser clip so its conversation tab can claim it. */
  managerId?: string;
  /** A streamed reply (`openReply`): the turn id and the clip's order in it, sent with the browser clip. */
  turn?: string;
  seq?: number;
  /** Sends the turn's closing frame (no audio) to the tabs instead of speaking. */
  end?: boolean;
  /** The clip's audio, already being made (a streamed reply synthesizes ahead); browser route only. */
  audio?: Promise<Uint8Array>;
}

/** What the engine (voice.host.ts) lends this module. */
export interface ExplicitCore {
  settings: () => VoiceSettings;
  /** `VoiceTelegram.speakNote`; it checks key and cost cap itself (`makeAudio`). */
  speakNote: (text: string) => Promise<string | null>;
  /** The server token; "" when only another provider has a key (speech.speak); null when nothing can speak. */
  token: () => Promise<string | null>;
  /** The language of our own sentences (test, preview, samples, bridge). */
  langOf: (s: VoiceSettings) => VoiceLang;
  /** The code sent with `text` a manager wrote. */
  textLang: (s: VoiceSettings, text: string) => string;
  /** The voices the speaking model is known to have; empty = not known. */
  voicesOf: (s: VoiceSettings, token: string) => Promise<VoiceInfo[]>;
  ttsCfg: (s: VoiceSettings, token: string, lang: string, voice?: string) => Promise<TtsConfig>;
  /** One delivery with the engine's failure rules; true when it was spoken. */
  guarded: (where: Where, cfg: TtsConfig, text: string, o?: DeliverOptions) => Promise<boolean>;
  /** Runs `fn` after what the engine is speaking now. */
  serial: <T>(fn: () => Promise<T>) => Promise<T>;
  tabReady: () => boolean;
  canPlay: () => boolean;
  probe: () => Promise<Pick<PresenceFacts, "hidIdleMs" | "locked" | "mediaAwake">>;
  quiet: () => boolean;
  /** Notices spoken in the last hour (the `maxPerHour` setting). */
  perHour: () => number;
  /** The last speech problem, and a way to record one (Settings shows it). */
  problem: () => { error: string | null; kind: string | null };
  refuse: (error: string) => void;
  clips: ClipStore;
  ttsOptions: () => TtsOptions;
  /** The engine's speech synthesis (providers, fallback and its one retry), outside the queue. */
  synth: (cfg: TtsConfig, text: string) => Promise<Uint8Array>;
  /** Where each spoken reply turn's speed is kept. */
  timings: Timings;
  /** Vault values to mask before anything is spoken. */
  secrets: () => Promise<readonly string[]>;
  now: () => number;
  claudeBin: string;
  model: string;
  run?: OneshotRun;
  testGapMs: number;
  previewGapMs: number;
}

export interface Explicit {
  /** Speaks `text` now in the conversation `scope`, as written (cleaned and masked, no rewrite); in Telegram as a voice note. */
  speak(text: string, scope: VoiceScope, o?: { managerId?: string }): Promise<SpeakResult>;
  /**
   * Starts a streamed reply for `managerId`'s dashboard chat; the readiness, cap and language are settled at the first chunk, where it
   * also takes the floor from an older reply still being read out (voice.floor.ts). Called at the reply's first text.
   */
  openReply(scope: VoiceScope, managerId: string, o?: ReplyOptions): ReplyStream;
  /** The owner cut the reply being read out short (T-877): the rest of it is not made or sent. True when one was being read out. */
  stopReply(): boolean;
  /** Plays the voices (of the gender `match` names, else all) one after another, each saying its number. */
  samples(scope: VoiceScope, match?: string): Promise<SamplesResult>;
  /** The voices the server offers. */
  voices(): Promise<VoiceInfo[]>;
  test(a: { where?: string }): Promise<VoiceTestResult>;
  preview(a: { voice?: string }): Promise<VoiceTestResult>;
}

export function createExplicit(c: ExplicitCore): Explicit {
  const hits: number[] = [];
  let lastTest = 0;
  let lastPreview = 0;
  let lastSamples = -Infinity;
  const used = () => {
    while (hits.length && c.now() - hits[0]! >= HOUR_MS) hits.shift();
    return hits.length;
  };
  const no = (why: string): SpeakResult => ({ spoken: false, where: null, why });

  /** The place a request in `scope` plays at, or why there is none. */
  async function placeOf(scope: VoiceScope): Promise<{ where: Where } | { why: string }> {
    if (scope === "telegram") return { why: NO_TELEGRAM_WHY };
    if (c.tabReady()) return { where: "browser" };
    return c.canPlay() && (await c.probe()).locked !== true ? { where: "computer" } : { why: NOWHERE_WHY };
  }
  /** Token, place and cap checks shared by speak and samples. */
  async function ready(scope: VoiceScope): Promise<{ s: VoiceSettings; token: string; where: Where } | { why: string }> {
    const s = c.settings();
    if (s.addressProblem) return { why: ADDRESS_PROBLEM_TEXT };
    const token = await c.token(); // "" = no server token, but another provider can speak
    if (token === null) return { why: NO_KEY_WHY };
    if (used() >= EXPLICIT_PER_HOUR) return { why: CAP_WHY };
    const place = await placeOf(scope);
    return "why" in place ? place : { s, token, where: place.where };
  }

  async function mask(text: string): Promise<string> {
    const secrets = await c.secrets().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
    return createRedactor(() => secrets)(text);
  }
  const UNREADABLE = "nothing in the text can be read out";

  async function speakInTelegram(text: string): Promise<SpeakResult> {
    if (used() >= EXPLICIT_PER_HOUR) return no(CAP_WHY);
    hits.push(c.now());
    const spoken = cleanForSpeech(await mask(text), SPEAK_MAX_CHARS);
    if (!spoken) return no(UNREADABLE);
    const why = await c.speakNote(spoken);
    return why === null ? { spoken: true, where: "telegram" } : no(why);
  }

  async function speak(text: string, scope: VoiceScope, o: { managerId?: string } = {}): Promise<SpeakResult> {
    if (scope === "telegram") return speakInTelegram(text);
    const r = await ready(scope);
    if ("why" in r) return no(r.why);
    hits.push(c.now());
    const masked = await mask(text);
    const lang = c.textLang(r.s, masked);
    const spoken = cleanForSpeech(masked, SPEAK_MAX_CHARS);
    if (!spoken) return no(UNREADABLE);
    const cfg = await c.ttsCfg(r.s, r.token, lang);
    const ok = await c.serial(() => c.guarded(r.where, cfg, spoken, { count: false, managerId: o.managerId }));
    return ok ? { spoken: true, where: r.where } : { spoken: false, where: r.where, why: c.problem().error ?? "it did not play" };
  }

  /** One voice speaks at a time, host-wide: the reply that started last has the floor. */
  const floor = new ReplyFloor(c.now);
  const openReply = (scope: VoiceScope, managerId: string, o: ReplyOptions = {}): ReplyStream =>
    openReplyStream({ c, ready, hit: () => void hits.push(c.now()), floor }, scope, managerId, o);

  async function voices(): Promise<VoiceInfo[]> {
    const s = c.settings();
    const token = s.addressProblem ? null : await c.token();
    if (!token) return [];
    const listed = await listVoiceInfo({ baseUrl: s.baseUrl, token, model: "", voice: "", lang: "" }, c.ttsOptions());
    const known = await c.voicesOf(s, token);
    return known.length && !listed.some((v) => known.some((k) => k.id === v.id)) ? known : listed; // the built-in names mean nothing to a model with its own
  }

  async function samples(scope: VoiceScope, match?: string): Promise<SamplesResult> {
    if (c.now() - lastSamples < SAMPLES_GAP_MS) return { samples: [], where: null, why: "samples just played; wait half a minute" };
    const r = await ready(scope);
    if ("why" in r) return { samples: [], where: null, why: r.why };
    lastSamples = c.now();
    hits.push(c.now());
    const gender = genderOfMatch(match);
    const list = (await voices()).filter((v) => !gender || v.gender === gender).slice(0, SAMPLES_MAX).map((v, i): VoiceSample => ({ ...v, n: i + 1 }));
    const lang = c.langOf(r.s);
    const played: VoiceSample[] = [];
    await c.serial(async () => {
      for (const v of list) {
        const cfg = await c.ttsCfg(r.s, r.token, lang, v.id);
        if (!(await c.guarded(r.where, cfg, sampleSpeech(v.n, v.gender, lang), { count: false }))) break;
        played.push(v);
      }
    });
    return played.length ? { samples: played, where: r.where } : { samples: [], where: r.where, why: c.problem().error ?? (list.length ? "the samples did not play" : noAddress(r.s) ? NO_ADDRESS_TEXT : "the server lists no such voice") };
  }

  // Owner-only is enforced at the API (managers cannot reach this verb). Here it counts toward the hourly cap and keeps
  // quiet hours unless the owner names a place.
  const test = async (a: { where?: string }): Promise<VoiceTestResult> => {
    const s = c.settings();
    const t0 = c.now();
    if (t0 - lastTest < c.testGapMs) return { ok: false, ms: 0, error: "A test just ran. Wait a few seconds." };
    /** A refused test is recorded as the last problem, so Settings shows it. */
    const refuse = (error: string) => (c.refuse(error), { ok: false, ms: 0, error });
    const named = a.where === "computer" || a.where === "browser" || a.where === "here";
    if (s.addressProblem) return refuse(ADDRESS_PROBLEM_TEXT);
    if (c.perHour() >= s.maxPerHour) return refuse("The hourly voice limit is reached");
    if (c.quiet() && !named) return refuse("It is quiet hours; pick a place to test");
    lastTest = t0;
    const token = await c.token();
    const want = named ? (a.where as VoiceTestWhere) : s.where;
    const where = want === "auto" ? (c.tabReady() ? "browser" : "computer") : want;
    if (token === null) return noAddress(s) ? { ok: false, ms: 0, error: NO_ADDRESS_TEXT } : refuse("No speech key is stored yet"); // not set up is no "last problem"
    if (where === "computer" && !c.canPlay()) return refuse("This computer cannot play sound right now");
    if (where === "browser" && !c.tabReady()) return refuse("No open browser tab is ready to play sound");
    const lang = c.langOf(s);
    let id: string | undefined;
    const cfg = await c.ttsCfg(s, token, lang);
    const ok = await c.serial(() => (where === "here" ? c.guarded("browser", cfg, TEST_SPEECH[lang], { onClip: (x) => void (id = x) }) : c.guarded(where, cfg, TEST_SPEECH[lang])));
    const p = c.problem();
    return ok ? { ok, ms: c.now() - t0, ...(id ? { id } : {}) } : { ok, ms: c.now() - t0, error: p.error ?? "The test did not play", ...(p.kind ? { kind: p.kind } : {}) };
  };

  /** One short sample in `voice` for the asking tab. Not a spoken update: no hourly cap, no last-problem record. */
  const preview = async (a: { voice?: string }): Promise<VoiceTestResult> => {
    const s = c.settings();
    const t0 = c.now();
    const voice = typeof a?.voice === "string" ? a.voice.trim() : "";
    if (!voice || voice.length > 64) return { ok: false, ms: 0, error: "Pick a voice to preview" };
    if (t0 - lastPreview < c.previewGapMs) return { ok: false, ms: 0, error: "A preview just played. Wait a moment." };
    if (s.addressProblem) return { ok: false, ms: 0, error: ADDRESS_PROBLEM_TEXT };
    if (noAddress(s)) return { ok: false, ms: 0, error: NO_ADDRESS_TEXT }; // a preview is the speech server's own voice
    const token = await c.token();
    if (!token) return { ok: false, ms: 0, error: "No speech key is stored yet" };
    lastPreview = t0;
    const lang = c.langOf(s);
    try {
      const audio = await synthesize(speakConfig("server", await c.ttsCfg(s, token, lang, voice)), PREVIEW_SPEECH[lang], c.ttsOptions());
      return { ok: true, ms: c.now() - t0, id: c.clips.put(audio) };
    } catch (err) {
      return { ok: false, ms: c.now() - t0, error: err instanceof Error ? err.message.slice(0, 200) : "The preview did not play", ...(err instanceof TtsError ? { kind: err.code } : {}) };
    }
  };

  return { speak, openReply, stopReply: () => floor.stop(), samples, voices, test, preview };
}
