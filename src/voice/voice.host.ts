import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../board/board.types.ts";
import type { OneshotRun } from "../claude/claude.oneshot.ts";
import { readableVaultValues } from "../feedback/feedback.vault.ts";
import { playerArgv } from "../sounds/sounds.play.ts";
import type { OutItem } from "../telegram/telegram.types.ts";
import { ADDRESS_PROBLEM_TEXT, AUTO_MODEL, DEFAULT_MODEL, FALLBACK_VOICES, type VoiceSettings } from "./voice.config.ts";
import { createClips } from "./voice.clips.ts";
import { createEventDedupe } from "./voice.dedupe.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import { createExplicit, NO_KEY_WHY, type DeliverOptions, type Explicit, type VoiceTestResult } from "./voice.explicit.ts";
import { createPlayer } from "./voice.play.ts";
import { BROWSER_READY_MS, probePresence, route, type PresenceFacts } from "./voice.presence.ts";
import { spokenSummary, splitSentences } from "./voice.speech.ts";
import { createTimings } from "./voice.timing.ts";
import { readJsonCapped } from "../speech/speech.http.ts";
import { fromCustom } from "../speech/speech.models.ts";
import { knownVoices, openAiPreferred } from "../speech/speech.openai.ts";
import { customVoice, customVoices } from "../speech/speech.pick.ts";
import { FilesComing, speakChain, type SpeakDeps } from "../speech/speech.speak.ts";
import type { SpeechModel } from "../speech/speech.types.ts";
import { audioType, call, listModels, listVoiceInfo, pickModel, TtsError, type TtsConfig, type TtsOptions } from "./voice.tts.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { plainLang } from "./voice.plain.ts";
import type { BrowserClip, VoiceInfo, VoiceItem, VoiceLang, VoiceRoute, VoiceStatus, VoiceTelegram } from "./voice.types.ts";

// The voice engine: collects owner notices, decides where (if anywhere) to speak them, writes a short summary, makes the
// audio and plays it on this Mac or in a dashboard tab. It only asks Telegram (injected) whether the owner is there.

export const VOICE_TIMING = { batchMs: 30_000, urgentMs: 5000, dedupeMs: 6 * 3_600_000, doneHoldMs: 10 * 60_000, staleMs: 15 * 60_000, retryMs: 2000, authPauseMs: 30 * 60_000, failPauseMs: 15 * 60_000, testGapMs: 10_000, previewGapMs: 3000, playKillMs: 60_000, voicesTtlMs: 10 * 60_000 };
const BATCH_MAX = 5;
const QUEUE_MAX = 20;
/** A server that doesn't answer its lists within this is spoken to with what is saved. */
const OFFER_TIMEOUT_MS = 5_000;
/** What the speech server lists: `speaks` = its speaking models with their voices. */
interface Offer { voices: string[]; models: string[]; speaks: SpeechModel[] }
const FAILS_BEFORE_PAUSE = 3;
const HOUR_MS = 3_600_000;
const RETRIED: ReadonlySet<string> = new Set(["server", "network", "timeout"]);
/** The engine's own host notices start with this tag; `offerItem` never speaks an item that does. */
export const VOICE_NOTICE_PREFIX = "Manager voice:";
const AUTH_NOTICE = `${VOICE_NOTICE_PREFIX} the speech server refused the key; update it in Settings › Voice › Manager voice`;
const DOWN_NOTICE = `${VOICE_NOTICE_PREFIX} the speech server is not answering; updates stay text only for now`;
export type { VoiceTestResult, VoiceTestWhere } from "./voice.explicit.ts";
export type { BrowserClip, VoiceStatus, VoiceTelegram } from "./voice.types.ts";

export interface VoiceDeps {
  settings: () => VoiceSettings;
  /** The speech token from the vault, or null; read per use, never stored here. */
  token: () => Promise<string | null>;
  lang: () => VoiceLang;
  /** Quiet hours or sleep mode. */
  quiet: () => boolean;
  telegram: VoiceTelegram;
  /** Tells the dashboard tabs a clip is ready to play. */
  toBrowser: (clip: BrowserClip) => void;
  /** Display name of a manager (null = the one the notice belongs to is not known). */
  nameOf: (managerId: string | null) => string;
  isChat: (managerId: string) => boolean;
  /** Shows one host notice to the owner; `withdraw` takes it back. */
  notice: (text: string) => void;
  withdraw: () => void;
  log: (line: string) => void;
  now?: () => number;
  claudeBin: string;
  /** Model of the summary (the basic tier). */
  model: string;
  volume: () => number;
  timing?: Partial<typeof VOICE_TIMING>;
  /** Test seams. */
  fetch?: typeof fetch;
  run?: OneshotRun;
  probe?: () => Promise<Pick<PresenceFacts, "hidIdleMs" | "locked" | "mediaAwake">>;
  play?: (file: string, volume: number) => Promise<void>;
  canPlay?: () => boolean;
  /** Vault values masked before speech on request (default: every readable vault value). */
  secrets?: () => Promise<readonly string[]>;
  /** Speaking providers after the speech server (speech.speak); absent = the speech server only. */
  speech?: Omit<SpeakDeps, "now" | "log">;
  /** This month's speech cost reached speech.monthlyCapUsd: `makeAudio` then uses this computer only: its own model, else the machine's voice. */
  monthCapReached?: () => Promise<boolean>;
}
export interface VoiceHost {
  offerItem(item: OutItem): void;
  onCard(managerId: string, card: Card): void;
  handlers: {
    "voice.status": () => Promise<VoiceStatus>;
    "voice.test": (a: { where?: string }) => Promise<VoiceTestResult>;
    /** A short sample of one voice as a clip id for the asking tab; not counted toward the hourly cap, at most one per `previewGapMs`. */
    "voice.preview": (a: { voice?: string }) => Promise<VoiceTestResult>;
    "voice.seen": (a: { visible?: boolean; audio?: boolean; input?: boolean }) => Promise<Record<string, never>>;
    "voice.clip": (a: { id: string }) => Promise<string | null>;
    /** The owner cut a spoken reply short (T-877): the rest is not made, this computer stops playing and every tab gets a stop frame. */
    "voice.stop": (a?: Record<string, never>) => Promise<{ stopped: boolean }>;
  };
  /** The mp3 of a clip made for a browser (for the API to serve), or null when it is gone. */
  clip(id: string): Uint8Array | null;
  /** Speech on request (speak now, samples, spoken replies); absent on a voice that could not start. */
  explicit?: Explicit;
  /**
   * The audio of `text` for a voice note: nothing is played, it works with voice off and does not count towards the
   * hourly cap. Never throws; `why` says why there is no audio.
   */
  makeAudio(text: string, lang: VoiceLang): Promise<{ audio: Uint8Array } | { why: string }>;
  /** Speaks what is queued now (tests, and a host that stops). */
  flush(): Promise<void>;
  dispose(): void;
}

const KIND: Partial<Record<OutItem["kind"], VoiceItem["kind"]>> = { approvals: "ask", questions: "ask", failed: "alert", done: "done" };
const hash = (s: string) => Bun.hash(s).toString(36);

export function startVoice(d: VoiceDeps): VoiceHost {
  const T = { ...VOICE_TIMING, ...d.timing };
  const now = d.now ?? Date.now;
  const probe = d.probe ?? (() => probePresence());
  const player = createPlayer(T.playKillMs);
  const play = d.play ?? player.play;
  const canPlay = d.canPlay ?? (() => playerArgv("x.mp3", 1) !== null);
  const abort = new AbortController();
  const seen = new Map<string, number>();
  const lastDone = new Map<string, number>();
  const spoken: number[] = []; // every delivery attempt, failed or not, for the hourly cap
  const events = createEventDedupe();
  let queue: VoiceItem[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerAt = 0;
  let chain: Promise<void> = Promise.resolve();
  const clips = createClips(now);
  const timings = createTimings();
  let webSeenAt: number | null = null;
  let browserAt: number | null = null;
  let pausedUntil = 0;
  /** The keys and addresses the pause is for (speaker.access): it ends at once when the owner corrects one. */
  let pausedFor = "";
  let fails = 0;
  let noticeText: string | null = null;
  let lastSpokenAt: number | null = null;
  let lastError: string | null = null;
  /** The kind of the last speech-server failure (auth, network, timeout, ...), so Settings can word it plainly. */
  let lastKind: string | null = null;
  /** What the server offers, per address and key: a new key or address is asked again at once. */
  let server: (Offer & { of: string; at: number }) | null = null;
  let disposed = false;
  let hush = 0; // one per owner stop (voice.stop): the sentences of a reply this computer was playing are dropped
  const speaker = speakChain({ order: () => ["server"], key: async () => null, ...d.speech, now, log: d.log });

  const tabReady = () => browserAt !== null && now() - browserAt < BROWSER_READY_MS;
  const perHour = () => {
    while (spoken.length && now() - spoken[0]! >= HOUR_MS) spoken.shift();
    return spoken.length;
  };
  const say = (text: string | null) => {
    if (text === noticeText) return;
    noticeText = text;
    if (text) d.notice(text);
    else d.withdraw();
  };
  /** The server's voices and models, cached for `voicesTtlMs`; a failed list reads as the built-in voices and no models. */
  async function offer(s: VoiceSettings, token: string): Promise<Offer> {
    const of = hash(`${s.baseUrl}\n${token}`);
    if (server?.of === of && now() - server.at <= T.voicesTtlMs) return server;
    const base = { baseUrl: s.baseUrl, token };
    const o = { fetch: d.fetch, signal: abort.signal, timeoutMs: OFFER_TIMEOUT_MS };
    const [info, models, speech] = await Promise.all([
      listVoiceInfo({ ...base, model: "", voice: "", lang: "" }, o).catch(() => null),
      listModels(base, o),
      call(`${s.baseUrl}/audio/speech/models`, { method: "GET" }, token, o).then((r) => (r.ok ? readJsonCapped(r) : null)).catch(() => null), // optional: most servers have none
    ]);
    server = { of, at: now(), voices: info?.map((v) => v.id) ?? [...FALLBACK_VOICES], models, speaks: fromCustom("speak", models.map((id) => ({ id })), speech, info) };
    return server;
  }
  /** The speaking model; `auto` = OpenAI's preferred one when the server lists only OpenAI's (as the page shows), else the first that looks like one. */
  function modelOf(s: VoiceSettings, o: Pick<Offer, "models" | "speaks"> | null): string {
    if (s.model !== AUTO_MODEL) return s.model;
    const best = openAiPreferred(o?.speaks ?? [], "speak");
    return best.length === 1 && knownVoices(best[0]!.id) ? best[0]!.id : pickModel(o?.models ?? [], DEFAULT_MODEL);
  }
  /** One speaking call's settings: the saved voice, or one the model has when it is known not to have that one. */
  async function ttsCfg(s: VoiceSettings, token: string, lang: string, voice = s.voice): Promise<TtsConfig> {
    const o = token ? await offer(s, token) : null;
    const model = modelOf(s, o);
    return { baseUrl: s.baseUrl, model, voice: customVoice(model, voice, lang, o?.speaks ?? null), lang, token };
  }
  const voicesOf = async (s: VoiceSettings, token: string): Promise<VoiceInfo[]> => {
    const o = await offer(s, token);
    return customVoices(modelOf(s, o), o.speaks).map(({ id, gender }) => ({ id, gender }));
  };
  /** Indonesian or English when voice.lang names one of them, else null. */
  function named(s: VoiceSettings): VoiceLang | null {
    const tag = s.lang?.replaceAll("_", "-") ?? "";
    return /^inggris\b/i.test(tag) ? "en" : listenLang(tag) || null;
  }
  /** The language of our own sentences, which exist in two: voice.lang when it is one of them, else the owner's (English when that is another one). */
  const langOf = (s: VoiceSettings): VoiceLang => named(s) ?? d.lang();
  /** The code sent with `text` a manager wrote: voice.lang ("ja" for "ja-JP"), else the managers' own language, else (Indonesian, English or none set) what the text is in. */
  const textLang = (s: VoiceSettings, text: string): string =>
    (s.lang ? named(s) ?? (/^([a-z]{2,3})(?:[-_]|$)/i.exec(s.lang)?.[1]?.toLowerCase() || d.lang()) : s.ownerLang ?? plainLang(text));

  const ttsOptions = (): TtsOptions => ({ fetch: d.fetch, signal: abort.signal });
  /** The server token; "" when it has none but a fallback provider has a key; null when nothing can speak. */
  const speakToken = async (): Promise<string | null> => (d.settings().baseUrl ? await d.token() : null) ?? ((await speaker.hasFallback()) ? "" : null);
  async function tts(cfg: TtsConfig, input: string): Promise<Uint8Array<ArrayBuffer>> {
    try {
      return await speaker.speak(cfg, input, ttsOptions());
    } catch (err) {
      if (!(err instanceof TtsError) || !RETRIED.has(err.code) || abort.signal.aborted || (await speaker.hasFallback())) throw err;
      await Bun.sleep(T.retryMs); // one retry for a network, timeout or 5xx failure when no other provider can speak
      return await speaker.speak(cfg, input, ttsOptions());
    }
  }

  /** Each sentence plays while the next one downloads. */
  async function playSentences(cfg: TtsConfig, text: string): Promise<void> {
    const parts = splitSentences(text);
    const dir = mkdtempSync(join(tmpdir(), "cm-voice-"));
    const fetchPart = (i: number) => {
      const p = tts(cfg, parts[i]!);
      p.catch(() => {}); // reported where it is awaited
      return p;
    };
    try {
      let next = parts.length ? fetchPart(0) : null;
      const h = hush;
      for (let i = 0; next; i++) {
        const audio = await next;
        if (h !== hush) break; // the owner stopped the speech: the sentences left are not played
        next = i + 1 < parts.length ? fetchPart(i + 1) : null;
        const file = join(dir, `${i}.${audioType(audio) === "audio/wav" ? "wav" : "mp3"}`);
        writeFileSync(file, audio, { mode: 0o600 });
        await play(file, d.volume());
        rmSync(file, { force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** `here` gives the clip to `onClip` (the asking tab plays it) instead of broadcasting it. */
  async function deliver(where: Exclude<VoiceRoute, "text">, cfg: TtsConfig, text: string, o: DeliverOptions): Promise<void> {
    const tag = { ...(o.managerId ? { managerId: o.managerId } : {}), ...(o.turn ? { turn: o.turn, seq: o.seq ?? 0 } : {}) };
    if (o.end) return where === "browser" ? d.toBrowser({ id: crypto.randomUUID(), text: "", at: now(), ...tag, end: true }) : undefined; // the reply is over: no audio
    if (where === "computer") return playSentences(cfg, text);
    const audio = await (o.audio ?? tts(cfg, text));
    if (o.onClip) return o.onClip(clips.put(audio));
    d.toBrowser({ id: clips.put(audio), text, at: now(), ...tag });
  }

  /** Runs one delivery with the failure rules; true when it was spoken. */
  async function guarded(where: Exclude<VoiceRoute, "text">, cfg: TtsConfig, text: string, o: DeliverOptions = {}): Promise<boolean> {
    if (o.count !== false) spoken.push(now()); // a failed attempt counts too, so a broken player or server is not retried without end
    try {
      await deliver(where, cfg, text, o);
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 200) : "voice failed";
      lastKind = err instanceof TtsError ? err.code : null;
      d.log(`voice: ${where} failed: ${lastError}`);
      if (err instanceof FilesComing) {
        lastKind = null; // this computer's files are on their way: nobody is at fault, so nothing is counted, paused or told
        return false;
      }
      const note = speaker.notice();
      pausedFor = await speaker.access(cfg);
      if (err instanceof TtsError && err.code === "auth") {
        pausedUntil = now() + T.authPauseMs;
        say(AUTH_NOTICE);
      } else if (++fails >= FAILS_BEFORE_PAUSE) {
        pausedUntil = now() + T.failPauseMs;
        fails = 0;
        say(DOWN_NOTICE);
      } else if (note) say(`${VOICE_NOTICE_PREFIX} ${note}`);
      return false;
    }
    fails = 0;
    lastError = null;
    lastKind = null;
    lastSpokenAt = now();
    const note = speaker.notice();
    say(note ? `${VOICE_NOTICE_PREFIX} ${note}` : null);
    return true;
  }

  async function makeAudio(text: string, lang: VoiceLang): Promise<{ audio: Uint8Array } | { why: string }> {
    try {
      const secrets = await (d.secrets ?? readableVaultValues)().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
      const input = createRedactor(() => secrets)(text);
      const s = d.settings();
      const code = s.lang && s.lang.toLowerCase() !== "auto" ? textLang(s, input) : lang; // a language he set wins, as in the dashboard
      // an unreadable ledger counts as reached: the machine's own voice costs nothing
      const capped = (await d.monthCapReached?.().catch((err) => (d.log(`voice: note: speech cost not read: ${err instanceof Error ? err.message : String(err)}`), true))) ?? false;
      if (capped) {
        const here = await speaker.speakHere({ baseUrl: "", model: "", voice: s.voice, lang: code, token: "" }, input, ttsOptions());
        if (here) return { audio: here };
        const own = d.speech?.builtIn;
        if (!own) return { why: "this month's speech cost limit is reached and this machine has no voice of its own" };
        return { audio: await own.speak(input, code, ttsOptions()) };
      }
      const token = await speakToken();
      if (token === null) return { why: s.addressProblem ? ADDRESS_PROBLEM_TEXT : NO_KEY_WHY };
      return { audio: await tts(await ttsCfg(s, token, code), input) };
    } catch (err) {
      const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      d.log(`voice: note failed: ${why}`);
      return { why };
    }
  }

  async function routeNow(s: VoiceSettings): Promise<VoiceRoute> {
    const facts: PresenceFacts = { ...(await probe()), webSeenAt, browserAt, telegramAt: d.telegram.ownerActiveAt() };
    return route(facts, s, { now: now(), quiet: d.quiet(), canPlay: canPlay() });
  }

  async function process(batch: VoiceItem[]): Promise<void> {
    const s = d.settings();
    if (disposed || !s.enabled || s.addressProblem || perHour() >= s.maxPerHour) return;
    if (now() < pausedUntil && (await speaker.access({ baseUrl: s.baseUrl, token: (await speakToken()) ?? "" })) === pausedFor) return;
    const items = batch.filter((i) => now() - i.at < T.staleMs);
    const token = items.length ? await speakToken() : null;
    if (token === null) return; // no speaking key: nothing runs; Settings shows how to set it
    const where = await routeNow(s);
    if (where === "text") return; // the owner reads it as text; no summary is paid for
    const lang = langOf(s);
    const sum = await spokenSummary(items, lang, { model: d.model, claudeBin: d.claudeBin, run: d.run, signal: abort.signal });
    d.log(`voice: ${where}, ${items.length} item(s), summary via ${sum.via}, $${sum.costUsd.toFixed(4)}`);
    const cfg = await ttsCfg(s, token, lang);
    if (disposed) return; // the host stopped while the server was asked for its models
    await guarded(where, cfg, sum.text);
  }

  function flushQueue(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    const batch = queue.slice(0, BATCH_MAX);
    queue = queue.slice(BATCH_MAX);
    if (queue.length) arm(T.batchMs);
    if (batch.length) chain = chain.then(() => process(batch)).catch((err) => d.log(`voice: ${err instanceof Error ? err.message : String(err)}`));
    return chain;
  }
  function arm(ms: number) {
    if (disposed) return;
    const at = now() + ms;
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => void flushQueue(), ms);
    timer.unref?.();
  }

  function enqueue(item: VoiceItem) {
    if (disposed || !d.settings().enabled) return;
    const t = now();
    if (t - (seen.get(item.key) ?? -Infinity) < T.dedupeMs) return;
    seen.set(item.key, t);
    for (const [k, at] of seen) if (t - at >= T.dedupeMs) seen.delete(k);
    if (item.kind === "done") {
      if (events.repeats(item, t)) return; // a push and a card for one event
      const hold = item.source ?? item.who;
      if (t - (lastDone.get(hold) ?? -Infinity) < T.doneHoldMs) return; // one "done" per manager per 10 minutes
      lastDone.set(hold, t);
    }
    queue = [...queue, item].slice(-QUEUE_MAX);
    arm(item.kind === "done" ? T.batchMs : T.urgentMs);
  }

  const status = async (): Promise<VoiceStatus> => {
    const s = d.settings();
    const token = await d.token();
    const offered = token && s.baseUrl ? await offer(s, token) : { voices: [...FALLBACK_VOICES], models: [], speaks: [] };
    const presence = await probe();
    return { running: true, enabled: s.enabled, token: token !== null, route: await routeNow(s), presence, lastSpokenAt, lastError: s.addressProblem ? ADDRESS_PROBLEM_TEXT : lastError, lastErrorKind: s.addressProblem ? null : lastKind, spokenThisHour: perHour(), browser: tabReady(), voices: offered.voices, models: offered.models, model: modelOf(s, offered), timing: timings.list() };
  };

  const serial = <R,>(fn: () => Promise<R>): Promise<R> => {
    const p = chain.then(fn);
    chain = p.then(() => {}, () => {}); // the caller gets the failure; the queue goes on
    return p;
  };
  const explicit = createExplicit({
    speakNote: async (text) => (d.telegram.speakNote ? d.telegram.speakNote(text) : "Telegram is not running"),
    settings: d.settings, token: speakToken, langOf, textLang, ttsCfg, voicesOf, guarded, serial, tabReady, canPlay, probe, quiet: d.quiet, perHour, clips, ttsOptions, now, synth: tts, timings,
    problem: () => ({ error: lastError, kind: lastKind }),
    refuse: (error) => void ((lastError = error), (lastKind = null)),
    secrets: d.secrets ?? readableVaultValues,
    claudeBin: d.claudeBin, model: d.model, run: d.run, testGapMs: T.testGapMs, previewGapMs: T.previewGapMs,
  });

  return {
    offerItem(item) {
      const kind = KIND[item.kind];
      if (!kind) return;
      if (item.text.startsWith(VOICE_NOTICE_PREFIX)) return; // the engine's own AUTH/DOWN notice is never spoken
      const key = item.dedupe ?? `${item.kind}:${hash(item.text)}`;
      const parts = key.split(":"); // `kind:managerId:...` names the source; a key without one holds under the shared name
      enqueue({ key, kind, who: d.nameOf(null), source: `push:${parts.length >= 3 ? parts[1] : ""}`, text: item.text, at: now() });
    },
    onCard(managerId, card) {
      if (!d.isChat(managerId)) return;
      const lines = card.state === "done" && card.open === 0 && card.debt.length === 0 ? card.done : card.state === "done-debt" ? card.debt.map((x) => x.text) : [];
      if (!lines.length) return;
      const kind = card.state === "done" ? "done" : "ask";
      enqueue({ key: `card:${managerId}:${kind}:${hash(lines.join("\n"))}`, kind, who: d.nameOf(managerId), text: lines.join(". "), at: now() });
    },
    handlers: {
      "voice.status": status,
      "voice.test": explicit.test,
      "voice.preview": explicit.preview,
      "voice.seen": async (a) => {
        if (a?.input !== false) webSeenAt = now();
        if (a?.visible && a.audio) browserAt = now();
        return {};
      },
      "voice.clip": async (a) => {
        const audio = typeof a?.id === "string" ? clips.get(a.id) : null;
        return audio ? Buffer.from(audio).toString("base64") : null;
      },
      "voice.stop": async () => {
        const stopped = explicit.stopReply(); // the T-841 floor: like a newer reply, the cut one makes and sends nothing more
        hush++;
        player.stop();
        d.toBrowser({ id: crypto.randomUUID(), text: "", at: now(), end: true, stop: true }); // the owner's other tabs stop too
        return { stopped };
      },
    },
    clip: (id) => clips.get(id),
    explicit,
    makeAudio,
    flush: flushQueue,
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      queue = [];
      abort.abort();
      player.stop();
    },
  };
}
