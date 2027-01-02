import type { OneshotRun } from "../claude/claude.oneshot.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import type { ClipStore } from "./voice.clips.ts";
import { FALLBACK_VOICES, type VoiceSettings } from "./voice.config.ts";
import { ReplyFloor, SPOKEN_MS_PER_CHAR } from "./voice.floor.ts";
import type { MachineFacts } from "./voice.presence.ts";
import { openReplyStream, type ReplyOptions, type ReplyStream } from "./voice.reply.stream.ts";
import { cleanForSpeech } from "./voice.speech.ts";
import { SAY } from "../speech/speech.listen.ts";
import type { SpeakAs } from "../speech/speech.speak.ts";
import { genderFromName, TtsError } from "./voice.tts.ts";
import type { Timings } from "./voice.timing.ts";
import type { SamplesResult, SpeakResult, VoiceInfo, VoiceLang, VoiceRoute, VoiceSample, VoiceScope } from "./voice.types.ts";

export { REPLY_PARALLEL, REPLY_STREAM_MAX_CHARS, type ReplyOptions, type ReplyStream } from "./voice.reply.stream.ts";

// Speech the owner asked for: the Settings test and preview, "speak this now", numbered voice samples and spoken replies
// (voice.reply.stream.ts). It skips the notice rules (away only, quiet hours, the hourly setting) but keeps its own host-wide cap.

/** Spoken requests and messages read out per hour across the host (a constant, not a setting). Guards against loops; with voice replies on
 *  a manager at work is read message by message, so this is far above what one can say in an hour. An answer he asked to hear counts as one. */
export const EXPLICIT_PER_HOUR = 300;
/** Longest text `speak` reads out. */
export const SPEAK_MAX_CHARS = 1000;
/** One samples call per this long; at most this many voices in it. */
export const SAMPLES_GAP_MS = 30_000;
export const SAMPLES_MAX = 10;
const HOUR_MS = 3_600_000;
const NOWHERE_WHY = "no open dashboard tab or this computer can play sound right now";
const PAGES_OFF_WHY = "voice is off in the open dashboard page";
/** Samples, streamed replies and the replies mode are dashboard only; a Telegram conversation gets voice notes instead. */
export const NO_TELEGRAM_WHY = "this works only in the dashboard; in Telegram, send a voice note and the answer is spoken, or press Listen under a long answer";
const CAP_WHY = "the hourly limit for spoken replies is reached";

const TEST_SPEECH: Record<VoiceLang, string> = { id: "Ini tes suara manajer. Kalau kamu mendengar ini, suaranya berfungsi.", en: "This is a manager voice test. If you hear this, it works." };
const PREVIEW_SPEECH: Record<VoiceLang, string> = { id: "Halo, ini suara manajer kamu.", en: "Hello, this is your manager's voice." };
/** What he hears when he only calls; one after another. */
export const GREET_SPEECH: Record<VoiceLang, readonly string[]> = {
  id: ["Iya, saya mendengarkan.", "Ya, silakan.", "Iya, ada yang bisa saya bantu?"],
  en: ["Yes, I'm listening.", "Go ahead.", "Yes, how can I help?"],
};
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
export interface VoiceTestResult { ok: boolean; ms: number; error?: string; kind?: string; id?: string; /** What a greeting says. */ text?: string }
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
  /** The turn waits in the tab behind the same manager's earlier ones. */
  follows?: boolean;
  /** The chat message the clip reads, sent with the browser clip. */
  msgId?: string;
  /** A clip of the quick sentence, sent with the browser clip. */
  quick?: true;
  /** Sends the turn's closing frame (no audio) to the tabs instead of speaking. */
  end?: boolean;
  /** The clip's audio, already being made (a streamed reply synthesizes ahead); browser route only. */
  audio?: Promise<Uint8Array>;
}

/** What the engine (voice.host.ts) lends this module. */
export interface ExplicitCore {
  settings: () => VoiceSettings;
  /** `VoiceTelegram.speakNote`; it checks itself whether this computer can speak (`makeAudio`). */
  speakNote: (text: string) => Promise<string | null>;
  /** "" when something on this computer can speak, null when nothing can. */
  token: () => Promise<string | null>;
  /** The language of our own sentences (test, preview, samples, bridge). */
  langOf: (s: VoiceSettings) => VoiceLang;
  /** The code sent with `text` a manager wrote. */
  textLang: (s: VoiceSettings, text: string, before?: string) => string;
  /** One delivery with the engine's failure rules; true when it was spoken. */
  guarded: (where: Where, cfg: SpeakAs, text: string, o?: DeliverOptions) => Promise<boolean>;
  /** Runs `fn` after what the engine is speaking now. */
  serial: <T>(fn: () => Promise<T>) => Promise<T>;
  tabReady: () => boolean;
  /** The dashboard pages that are open, also hidden or never clicked ones, and those with voice on; null when nothing recent is known. */
  pagesOpen: () => { open: number; on: number } | null;
  canPlay: () => boolean;
  probe: () => Promise<MachineFacts>;
  quiet: () => boolean;
  /** Notices spoken in the last hour (the `maxPerHour` setting). */
  perHour: () => number;
  /** The last speech problem, and a way to record one (Settings shows it). */
  problem: () => { error: string | null; kind: string | null };
  refuse: (error: string) => void;
  clips: ClipStore;
  /** The engine's speech synthesis (with its one retry), outside the queue. */
  synth: (cfg: SpeakAs, text: string) => Promise<Uint8Array>;
  /** Where each spoken reply turn's speed is kept. */
  timings: Timings;
  /** Vault values to mask before anything is spoken. */
  secrets: () => Promise<readonly string[]>;
  /** Has the voice and the values above ready before the next reply asks for them. Returns at once, never throws. */
  prepare: () => void;
  /** Stops what is playing now, on this computer and in every tab (the T-877 stop frame). */
  silence: () => void;
  /** How often a reply that waits for another manager's looks again. */
  floorStepMs: number;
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
   * Starts a streamed reply for one turn in `managerId`'s dashboard chat; the readiness, cap and language are settled at each message's
   * first chunk, where it also waits for the floor, or takes it from another manager's reply (voice.floor.ts). Called at its first text.
   */
  openReply(scope: VoiceScope, managerId: string, o?: ReplyOptions): ReplyStream;
  /** The owner stopped the voice (T-877), or what one manager still has to read is stale: nothing more of it is made or sent, and what a
   *  tab or this computer plays stops. True when something was being read out. */
  stopReply(why?: string, managerId?: string): boolean;
  /** Where a dashboard reply would be spoken now, or why it would not. */
  place(): Promise<{ where: Where } | { why: string }>;
  /** A reply is likely soon: the voice and what it needs are loaded ahead. Returns at once. */
  prepare(): void;
  /** Plays the voices (of the gender `match` names, else all) one after another, each saying its number. */
  samples(scope: VoiceScope, match?: string): Promise<SamplesResult>;
  /** This computer's voices; none when nothing here can speak. */
  voices(): Promise<VoiceInfo[]>;
  test(a: { where?: string }): Promise<VoiceTestResult>;
  preview(a: { voice?: string }): Promise<VoiceTestResult>;
  /** The next greeting in the owner's voice, as a clip id for the asking tab. */
  greet(): Promise<VoiceTestResult>;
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

  /** The place a request in `scope` plays at, or why there is none. An open page comes before this computer, where he may not sit: one that
   *  cannot sound yet keeps the clip and says "Click to hear". */
  async function placeOf(scope: VoiceScope): Promise<{ where: Where } | { why: string }> {
    if (scope === "telegram") return { why: NO_TELEGRAM_WHY };
    const pages = c.pagesOpen();
    if (pages ? pages.open > 0 && pages.on > 0 : c.tabReady()) return { where: "browser" };
    if (pages && pages.open > 0) return { why: PAGES_OFF_WHY };
    if (!c.canPlay()) return { why: NOWHERE_WHY };
    const { locked, viewed } = await c.probe();
    return locked !== true && !viewed ? { where: "computer" } : { why: NOWHERE_WHY };
  }
  /** Engine, place and cap checks shared by speak, samples and replies; `counted`: the cap was already paid for it. */
  async function ready(scope: VoiceScope, counted = false): Promise<{ s: VoiceSettings; where: Where } | { why: string }> {
    if ((await c.token()) === null) return { why: SAY.cantHere };
    if (!counted && used() >= EXPLICIT_PER_HOUR) return { why: CAP_WHY };
    const place = await placeOf(scope);
    return "why" in place ? place : { s: c.settings(), where: place.where };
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
    const id = o.managerId;
    const ok = await c.serial(async () => {
      if (id && r.where === "computer") said.set(id, Infinity); // it plays until `guarded` returns; a tab plays the clip after that
      const played = await c.guarded(r.where, { voice: r.s.voice, lang }, spoken, { count: false, managerId: id });
      if (id && r.where === "computer") said.delete(id);
      else if (id && played) said.set(id, Math.max(floor.until(), ...said.values()) + spoken.length * SPOKEN_MS_PER_CHAR);
      return played;
    });
    return ok ? { spoken: true, where: r.where } : { spoken: false, where: r.where, why: c.problem().error ?? "it did not play" };
  }

  /** One manager's voice speaks at a time, host-wide. */
  const floor = new ReplyFloor(c.now, c.floorStepMs);
  /** When what each manager had `speak` say has probably been heard: it is not on the floor, and his new message stops it all the same. */
  const said = new Map<string, number>();
  /** What each manager's turns still have to say, in order; one that waits for the floor holds up no other manager. */
  const lines = new Map<string, Promise<void>>();
  function inLine(managerId: string, fn: () => void | Promise<void>): void {
    const p = (lines.get(managerId) ?? Promise.resolve()).then(fn);
    lines.set(managerId, p);
    void p.finally(() => void (lines.get(managerId) === p && lines.delete(managerId)));
  }
  const openReply = (scope: VoiceScope, managerId: string, o: ReplyOptions = {}): ReplyStream =>
    openReplyStream({ c, ready, hit: () => void hits.push(c.now()), floor, line: (fn) => inLine(managerId, fn) }, scope, managerId, o);
  function stopReply(why = "the owner stopped the voice", managerId?: string): boolean {
    const speaks = [...said].some(([id, until]) => (managerId === undefined || id === managerId) && until > c.now());
    const plays = managerId === undefined || speaks || floor.has(managerId); // another manager's voice goes on when this one has said nothing
    const busy = floor.stop(why, managerId);
    if (plays) (said.clear(), c.silence()); // the stop reaches every clip a page has
    return busy || speaks;
  }

  const voices = async (): Promise<VoiceInfo[]> => ((await c.token()) === null ? [] : FALLBACK_VOICES.map((id) => ({ id, gender: genderFromName(id) })));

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
        if (!(await c.guarded(r.where, { voice: v.id, lang }, sampleSpeech(v.n, v.gender, lang), { count: false }))) break;
        played.push(v);
      }
    });
    return played.length ? { samples: played, where: r.where } : { samples: [], where: r.where, why: c.problem().error ?? (list.length ? "the samples did not play" : "this computer has no such voice") };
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
    if (c.perHour() >= s.maxPerHour) return refuse("The hourly voice limit is reached");
    if (c.quiet() && !named) return refuse("It is quiet hours; pick a place to test");
    lastTest = t0;
    const want = named ? (a.where as VoiceTestWhere) : s.where;
    if ((await c.token()) === null) return { ok: false, ms: 0, error: SAY.cantHere }; // no "last problem": the page says it by itself
    const place = want === "auto" ? await placeOf("web") : { where: want };
    if ("why" in place) return refuse(place.why);
    const { where } = place;
    if (where === "computer" && !c.canPlay()) return refuse("This computer cannot play sound right now");
    if (want === "browser" && !c.tabReady()) return refuse("No open browser tab is ready to play sound");
    const lang = c.langOf(s);
    let id: string | undefined;
    const cfg = { voice: s.voice, lang };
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
    if ((await c.token()) === null) return { ok: false, ms: 0, error: SAY.cantHere };
    lastPreview = t0;
    const lang = c.langOf(s);
    return clipOf({ voice, lang }, PREVIEW_SPEECH[lang], t0, "The preview did not play");
  };

  /** `text` as a clip for the asking tab, or why there is none. */
  async function clipOf(cfg: SpeakAs, text: string, t0: number, failed: string): Promise<VoiceTestResult> {
    try {
      const audio = await c.synth(cfg, text);
      return { ok: true, ms: c.now() - t0, id: c.clips.put(audio) };
    } catch (err) {
      return { ok: false, ms: c.now() - t0, error: err instanceof Error ? err.message.slice(0, 200) : failed, ...(err instanceof TtsError ? { kind: err.code } : {}) };
    }
  }

  let greeted = 0;
  /** As preview: not a spoken update, so no gap, no hourly cap and no last-problem record. */
  const greet = async (): Promise<VoiceTestResult> => {
    const s = c.settings();
    const t0 = c.now();
    if ((await c.token()) === null) return { ok: false, ms: 0, error: SAY.cantHere };
    const lang = c.langOf(s);
    const text = GREET_SPEECH[lang][greeted++ % GREET_SPEECH[lang].length]!;
    return { ...(await clipOf({ voice: s.voice, lang }, text, t0, "The greeting did not play")), text };
  };

  return { speak, openReply, stopReply, place: () => ready("web"), prepare: c.prepare, samples, voices, test, preview, greet };
}
