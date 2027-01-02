import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../board/board.types.ts";
import type { OneshotRun } from "../claude/claude.oneshot.ts";
import { vaultValuesByName } from "../feedback/feedback.vault.ts";
import { indexSignature } from "../secrets/secrets.index.ts";
import { playerArgv } from "../sounds/sounds.play.ts";
import type { OutItem } from "../telegram/telegram.types.ts";
import { DEFAULT_MODEL, FALLBACK_VOICES, type VoiceSettings } from "./voice.config.ts";
import { createClips } from "./voice.clips.ts";
import { createEventDedupe } from "./voice.dedupe.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import { createExplicit, type DeliverOptions, type Explicit, type VoiceTestResult } from "./voice.explicit.ts";
import { FLOOR_STEP_MS } from "./voice.floor.ts";
import type { SoundType } from "./voice.ears.types.ts";
import { createMasks } from "./voice.masks.ts";
import { createPlayer } from "./voice.play.ts";
import { BROWSER_READY_MS, type MachineFacts, PAGES_FRESH_MS, probePresence, route, type PresenceFacts } from "./voice.presence.ts";
import { spokenSummary, splitSentences } from "./voice.speech.ts";
import { createTimings } from "./voice.timing.ts";
import { SAY } from "../speech/speech.listen.ts";
import { CantSpeakLang, FilesComing, speakChain, type SpeakAs, type SpeakDeps } from "../speech/speech.speak.ts";
import { audioType, TtsError, type TtsOptions } from "./voice.tts.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { clearLang } from "./voice.which.ts";
import type { BrowserClip, VoiceItem, VoiceLang, VoiceRoute, VoiceStatus, VoiceTelegram } from "./voice.types.ts";

// The voice engine: collects owner notices, decides where (if anywhere) to speak them, writes a short summary, makes the
// audio and plays it on this Mac or in a dashboard tab. It only asks Telegram (injected) whether the owner is there.

export const VOICE_TIMING = { batchMs: 30_000, urgentMs: 5000, dedupeMs: 6 * 3_600_000, doneHoldMs: 10 * 60_000, staleMs: 15 * 60_000, retryMs: 2000, failPauseMs: 15 * 60_000, testGapMs: 10_000, previewGapMs: 3000, playKillMs: 60_000, floorStepMs: FLOOR_STEP_MS };
const BATCH_MAX = 5;
const QUEUE_MAX = 20;
const FAILS_BEFORE_PAUSE = 3;
const HOUR_MS = 3_600_000;
const RETRIED: ReadonlySet<string> = new Set(["server", "network", "timeout"]);
/** The engine's own host notices start with this tag; `offerItem` never speaks an item that does. */
export const VOICE_NOTICE_PREFIX = "Manager voice:";
const DOWN_NOTICE = `${VOICE_NOTICE_PREFIX} this computer's voice is not answering; updates stay text only for now`;
export type { VoiceTestResult, VoiceTestWhere } from "./voice.explicit.ts";
export type { BrowserClip, VoiceStatus, VoiceTelegram } from "./voice.types.ts";

export interface VoiceDeps {
  settings: () => VoiceSettings;
  /** "" when something on this computer can speak, null when nothing can. Never a key, and never sent anywhere. */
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
  probe?: () => Promise<Omit<MachineFacts, "viewed"> & { viewed?: boolean }>;
  play?: (file: string, volume: number) => Promise<void>;
  canPlay?: () => boolean;
  /** Vault values masked before speech on request (default: every readable vault value). */
  secrets?: () => Promise<readonly string[]>;
  /** Has the engine load its voice before a reply needs it. Returns at once, never throws. */
  warm?: () => void;
  /** The speaker's usage rows and files, and the machine's own voice. */
  speech?: Omit<SpeakDeps, "now" | "log">;
}
export interface VoiceHost {
  offerItem(item: OutItem): void;
  onCard(managerId: string, card: Card): void;
  handlers: {
    "voice.status": () => Promise<VoiceStatus>;
    "voice.test": (a: { where?: string }) => Promise<VoiceTestResult>;
    /** A short sample of one voice as a clip id for the asking tab; not counted toward the hourly cap, at most one per `previewGapMs`. */
    "voice.preview": (a: { voice?: string }) => Promise<VoiceTestResult>;
    /** A short spoken greeting as a clip id for the asking tab (he called and said no more). */
    "voice.greet": () => Promise<VoiceTestResult>;
    "voice.seen": (a: { visible?: boolean; audio?: boolean; input?: boolean }) => Promise<Record<string, never>>;
    "voice.pages": (a: { open?: unknown; on?: unknown; talk?: unknown }) => Promise<Record<string, never>>;
    "voice.clip": (a: { id: string }) => Promise<string | null>;
    /** The owner cut a spoken reply short (T-877): the rest is not made, this computer stops playing and every tab gets a stop frame. */
    "voice.stop": (a?: Record<string, never>) => Promise<{ stopped: boolean }>;
  };
  /** The mp3 of a clip made for a browser (for the API to serve), or null when it is gone. */
  clip(id: string): Uint8Array | null;
  /** Another Mac's clip on this computer (voice.ears.ts), in the same queue as its own speech: `started` when the sound begins, `done`
   *  rejects when the player failed, `stop` ends it at once. */
  playClip(audio: Uint8Array, type: SoundType, started: () => void): { done: Promise<void>; stop(): void };
  canPlay(): boolean;
  /** A conversation by voice is open in a dashboard page of this computer. */
  talking(): boolean;
  /** Speech on request (speak now, samples, spoken replies); absent on a voice that could not start. */
  explicit?: Explicit;
  /**
   * The audio of `text` for a voice note: nothing is played, it works with voice off and does not count towards the
   * hourly cap. Never throws; `why` says why there is no audio.
   */
  makeAudio(text: string): Promise<{ audio: Uint8Array } | { why: string }>;
  /** Speaks what is queued now (tests, and a host that stops). */
  flush(): Promise<void>;
  dispose(): void;
}

const KIND: Partial<Record<OutItem["kind"], VoiceItem["kind"]>> = { approvals: "ask", questions: "ask", failed: "alert", done: "done" };
/** A number of pages as it came over the socket; anything else counts as none. */
const countOf = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0);
const hash = (s: string) => Bun.hash(s).toString(36);

export function startVoice(d: VoiceDeps): VoiceHost {
  const T = { ...VOICE_TIMING, ...d.timing };
  const now = d.now ?? Date.now;
  const probe = async (): Promise<MachineFacts> => ({ viewed: false, ...(await (d.probe ?? probePresence)()) });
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
  let pages: { open: number; on: number; talk: boolean; at: number } | null = null;
  let pausedUntil = 0;
  let fails = 0;
  let noticeText: string | null = null;
  let lastSpokenAt: number | null = null;
  let lastError: string | null = null;
  /** The kind of the last speaking failure (server, timeout, ...), so Settings can word it plainly. */
  let lastKind: string | null = null;
  let disposed = false;
  let hush = 0; // one per owner stop (voice.stop): the sentences of a reply this computer was playing are dropped
  const speaker = speakChain({ ...d.speech, now, log: d.log });

  const tabReady = () => browserAt !== null && now() - browserAt < BROWSER_READY_MS;
  const pagesOpen = () => (pages && now() - pages.at < PAGES_FRESH_MS ? pages : null);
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
  /** Indonesian or English when voice.lang names one of them, else null. */
  function named(s: VoiceSettings): VoiceLang | null {
    const tag = s.lang?.replaceAll("_", "-") ?? "";
    return /^inggris\b/i.test(tag) ? "en" : listenLang(tag) || null;
  }
  /** The language of our own sentences, which exist in two: voice.lang when it is one of them, else the owner's (English when that is another one). */
  const langOf = (s: VoiceSettings): VoiceLang => named(s) ?? d.lang();
  /** The code sent with `text` a manager wrote: voice.lang ("ja" for "ja-JP"), else the managers' own language, else (Indonesian, English or
   *  none set) what the text is clearly in, else `before` (the sentence before it), else the owner's. */
  const textLang = (s: VoiceSettings, text: string, before?: string): string =>
    (s.lang && s.lang.toLowerCase() !== "auto" ? named(s) ?? (/^([a-z]{2,3})(?:[-_]|$)/i.exec(s.lang)?.[1]?.toLowerCase() || d.lang()) : s.ownerLang ?? clearLang(text) ?? before ?? d.lang());

  const ttsOptions = (): TtsOptions => ({ fetch: d.fetch, signal: abort.signal });
  async function tts(cfg: SpeakAs, input: string): Promise<Uint8Array<ArrayBuffer>> {
    try {
      return await speaker.speak(cfg, input, ttsOptions());
    } catch (err) {
      if (!(err instanceof TtsError) || err instanceof FilesComing || err instanceof CantSpeakLang || !RETRIED.has(err.code) || abort.signal.aborted || d.speech?.builtIn) throw err;
      await Bun.sleep(T.retryMs); // one retry for a failure that may pass, when the machine has no voice of its own
      return await speaker.speak(cfg, input, ttsOptions());
    }
  }

  /** Each sentence plays while the next one is made. */
  async function playSentences(cfg: SpeakAs, text: string): Promise<void> {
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
  async function deliver(where: Exclude<VoiceRoute, "text">, cfg: SpeakAs, text: string, o: DeliverOptions): Promise<void> {
    const tag = { ...(o.managerId ? { managerId: o.managerId } : {}), ...(o.msgId ? { msgId: o.msgId } : {}), ...(o.turn ? { turn: o.turn, seq: o.seq ?? 0, ...(o.follows ? { follows: true as const } : {}), ...(o.quick ? { quick: o.quick } : {}) } : {}) };
    if (o.end) return where === "browser" ? d.toBrowser({ id: crypto.randomUUID(), text: "", at: now(), ...tag, end: true }) : undefined; // the reply is over: no audio
    if (where === "computer") return playSentences(cfg, text);
    const audio = await (o.audio ?? tts(cfg, text));
    if (o.onClip) return o.onClip(clips.put(audio));
    d.toBrowser({ id: clips.put(audio), text, at: now(), ...tag });
  }

  /** Runs one delivery with the failure rules; true when it was spoken. */
  async function guarded(where: Exclude<VoiceRoute, "text">, cfg: SpeakAs, text: string, o: DeliverOptions = {}): Promise<boolean> {
    if (o.count !== false) spoken.push(now()); // a failed attempt counts too, so a broken player or server is not retried without end
    try {
      await deliver(where, cfg, text, o);
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 200) : "voice failed";
      lastKind = err instanceof TtsError ? err.code : null;
      d.log(`voice: ${where} failed: ${lastError}`);
      if (err instanceof FilesComing || err instanceof CantSpeakLang) {
        lastKind = null; // files on their way, or a language nothing here speaks: nobody is at fault, so nothing is counted, paused or told
        return false;
      }
      const note = speaker.notice();
      if (++fails >= FAILS_BEFORE_PAUSE) {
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

  async function makeAudio(text: string): Promise<{ audio: Uint8Array } | { why: string }> {
    try {
      const secrets = await masks.values().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
      const input = createRedactor(() => secrets)(text);
      const s = d.settings();
      if ((await d.token()) === null) return { why: SAY.cantHere };
      return { audio: await tts({ voice: s.voice, lang: textLang(s, input) }, input) };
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
    if (disposed || !s.enabled || perHour() >= s.maxPerHour || now() < pausedUntil) return;
    const items = batch.filter((i) => now() - i.at < T.staleMs);
    if (!items.length || (await d.token()) === null) return; // nothing here can speak: nothing runs
    const where = await routeNow(s);
    if (where === "text") return; // the owner reads it as text; no summary is paid for
    const lang = langOf(s);
    const sum = await spokenSummary(items, lang, { model: d.model, claudeBin: d.claudeBin, run: d.run, signal: abort.signal });
    d.log(`voice: ${where}, ${items.length} item(s), summary via ${sum.via}, $${sum.costUsd.toFixed(4)}`);
    if (disposed) return; // the host stopped while the summary was written
    await guarded(where, { voice: s.voice, lang }, sum.text);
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
    const presence = await probe();
    return { running: true, enabled: s.enabled, token: token !== null, route: await routeNow(s), presence, lastSpokenAt, lastError, lastErrorKind: lastKind, spokenThisHour: perHour(), browser: tabReady(), voices: [...FALLBACK_VOICES], models: [DEFAULT_MODEL], model: DEFAULT_MODEL, timing: timings.list() };
  };

  const serial = <R,>(fn: () => Promise<R>): Promise<R> => {
    const p = chain.then(fn);
    chain = p.then(() => {}, () => {}); // the caller gets the failure; the queue goes on
    return p;
  };
  function playClip(audio: Uint8Array, type: SoundType, started: () => void): { done: Promise<void>; stop(): void } {
    let state: "waiting" | "sounding" | "over" = "waiting";
    let halt!: () => void;
    const halted = new Promise<void>((r) => (halt = r));
    const done = serial(async () => {
      if (state === "over" || disposed) return;
      const dir = mkdtempSync(join(tmpdir(), "cm-voice-"));
      try {
        const file = join(dir, `clip.${type}`);
        writeFileSync(file, audio, { mode: 0o600 });
        const sound = play(file, d.volume());
        state = "sounding";
        started();
        await Promise.race([sound, halted]);
      } finally {
        state = "over";
        rmSync(dir, { recursive: true, force: true });
      }
    });
    return {
      done,
      stop() {
        if (state === "sounding") player.stop();
        state = "over";
        halt();
      },
    };
  }
  const given = d.secrets;
  const masks = createMasks({ now, log: d.log, ...(given ? { read: async () => new Map((await given()).map((v) => [v, v])), signature: () => "" } : { read: vaultValuesByName, signature: indexSignature }) });
  /** Everything being read out stops: this computer's player and every tab. */
  function silence(): void {
    hush++;
    player.stop();
    d.toBrowser({ id: crypto.randomUUID(), text: "", at: now(), end: true, stop: true });
  }
  const explicit = createExplicit({
    speakNote: async (text) => (d.telegram.speakNote ? d.telegram.speakNote(text) : "Telegram is not running"),
    settings: d.settings, token: d.token, langOf, textLang, guarded, serial, tabReady, pagesOpen, canPlay, probe, quiet: d.quiet, perHour, clips, now, synth: tts, timings,
    problem: () => ({ error: lastError, kind: lastKind }),
    refuse: (error) => void ((lastError = error), (lastKind = null)),
    secrets: masks.values, prepare: () => (d.warm?.(), masks.ahead()), silence, floorStepMs: T.floorStepMs,
    claudeBin: d.claudeBin, model: d.model, run: d.run, testGapMs: T.testGapMs, previewGapMs: T.previewGapMs,
  });

  return {
    offerItem(item) {
      const kind = KIND[item.kind];
      if (!kind) return;
      if (item.text.startsWith(VOICE_NOTICE_PREFIX)) return; // the engine's own notice is never spoken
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
      "voice.greet": explicit.greet,
      "voice.seen": async (a) => {
        if (a?.input !== false) webSeenAt = now();
        if (a?.visible && a.audio) browserAt = now();
        return {};
      },
      "voice.pages": async (a) => {
        pages = { open: countOf(a?.open), on: countOf(a?.on), talk: a?.talk === true, at: now() };
        return {};
      },
      "voice.clip": async (a) => {
        const audio = typeof a?.id === "string" ? clips.get(a.id) : null;
        return audio ? Buffer.from(audio).toString("base64") : null;
      },
      "voice.stop": async () => ({ stopped: explicit.stopReply() }),
    },
    clip: (id) => clips.get(id),
    playClip,
    canPlay,
    talking: () => pagesOpen()?.talk === true,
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
