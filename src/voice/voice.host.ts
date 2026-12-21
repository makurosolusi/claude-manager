import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../board/board.types.ts";
import type { OneshotRun } from "../claude/claude.oneshot.ts";
import { playerArgv } from "../sounds/sounds.play.ts";
import type { OutItem } from "../telegram/telegram.types.ts";
import { ADDRESS_PROBLEM_TEXT, AUTO_MODEL, DEFAULT_MODEL, FALLBACK_VOICES, type VoiceSettings } from "./voice.config.ts";
import { createClips } from "./voice.clips.ts";
import { createEventDedupe } from "./voice.dedupe.ts";
import { createPlayer } from "./voice.play.ts";
import { BROWSER_READY_MS, probePresence, route, type PresenceFacts } from "./voice.presence.ts";
import { spokenSummary, splitSentences } from "./voice.speech.ts";
import { listModels, listVoices, pickModel, synthesize, TtsError, type TtsConfig } from "./voice.tts.ts";
import type { VoiceItem, VoiceLang, VoiceRoute } from "./voice.types.ts";

// The voice engine: collects owner notices, decides where (if anywhere) to speak them, writes a short summary, makes the
// audio and plays it on this Mac or hands an mp3 to Telegram. Telegram is injected; nothing here imports it.

export const VOICE_TIMING = { batchMs: 30_000, urgentMs: 5000, dedupeMs: 6 * 3_600_000, doneHoldMs: 10 * 60_000, staleMs: 15 * 60_000, retryMs: 2000, authPauseMs: 30 * 60_000, failPauseMs: 15 * 60_000, testGapMs: 10_000, previewGapMs: 3000, playKillMs: 60_000, voicesTtlMs: 10 * 60_000 };
const BATCH_MAX = 5;
const QUEUE_MAX = 20;
const FAILS_BEFORE_PAUSE = 3;
const HOUR_MS = 3_600_000;
/** The engine's own host notices start with this tag; `offerItem` never speaks an item that does. */
export const VOICE_NOTICE_PREFIX = "Manager voice:";
const AUTH_NOTICE = `${VOICE_NOTICE_PREFIX} the speech server refused the key; update it in Settings › Notifications › Manager voice`;
const DOWN_NOTICE = `${VOICE_NOTICE_PREFIX} the speech server is not answering; updates stay text only for now`;
const TEST_SPEECH: Record<VoiceLang, string> = { id: "Ini tes suara manajer. Kalau kamu mendengar ini, suaranya berfungsi.", en: "This is a manager voice test. If you hear this, it works." };
const PREVIEW_SPEECH: Record<VoiceLang, string> = { id: "Halo, ini suara manajer kamu.", en: "Hello, this is your manager's voice." };
/** Where a test can be sent: a named place, or `here` = make a clip and hand its id back for the asking tab to play. */
export type VoiceTestWhere = "computer" | "browser" | "telegram" | "here";
export interface VoiceTestResult { ok: boolean; ms: number; error?: string; kind?: string; id?: string }

export interface VoiceTelegram {
  sendable(): boolean;
  sendVoice(audio: Blob, caption: string): Promise<unknown>;
  /** Epoch ms of the owner's last Telegram message, or null. */
  ownerActiveAt(): number | null;
}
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
}
/** A clip made for the dashboard tabs; the host wiring broadcasts it and a tab fetches the mp3 by `id` (`voice.clip`). */
export interface BrowserClip {
  id: string;
  text: string;
  at: number;
}

export interface VoiceStatus {
  /** The engine runs; false only from the stand-in host.voice.ts answers with when it could not start (then `reason` says why). */
  running: boolean;
  reason?: string;
  enabled: boolean;
  token: boolean;
  route: VoiceRoute;
  presence: Pick<PresenceFacts, "hidIdleMs" | "locked" | "mediaAwake">;
  lastSpokenAt: number | null;
  lastError: string | null;
  /** auth, server, network, timeout or format when the speech server failed; null otherwise. */
  lastErrorKind: string | null;
  spokenThisHour: number;
  /** A dashboard tab is open, visible and able to play sound. */
  browser: boolean;
  voices: string[];
  /** Models the server lists (empty when it has no list) and the one speaking uses now (`voice.model`, or the pick for "auto"). */
  models: string[];
  model: string;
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
  };
  /** The mp3 of a clip made for a browser (for the API to serve), or null when it is gone. */
  clip(id: string): Uint8Array | null;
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
  let webSeenAt: number | null = null;
  let browserAt: number | null = null;
  let pausedUntil = 0;
  let fails = 0;
  let noticeText: string | null = null;
  let lastSpokenAt: number | null = null;
  let lastError: string | null = null;
  /** The kind of the last speech-server failure (auth, network, timeout, ...), so Settings can word it plainly. */
  let lastKind: string | null = null;
  let lastTest = 0;
  let lastPreview = 0;
  /** What the server offers, per address and key: a new key or address is asked again at once. */
  let server: { of: string; at: number; voices: string[]; models: string[] } | null = null;
  let disposed = false;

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
  async function offer(s: VoiceSettings, token: string): Promise<{ voices: string[]; models: string[] }> {
    const of = hash(`${s.baseUrl}\n${token}`);
    if (server?.of === of && now() - server.at <= T.voicesTtlMs) return server;
    const base = { baseUrl: s.baseUrl, token };
    const o = { fetch: d.fetch, signal: abort.signal };
    const [v, models] = await Promise.all([listVoices({ ...base, model: "", voice: "", lang: "" }, o).catch(() => [...FALLBACK_VOICES]), listModels(base, o)]);
    server = { of, at: now(), voices: v, models };
    return server;
  }
  const modelOf = (s: VoiceSettings, models: readonly string[]) => (s.model === AUTO_MODEL ? pickModel(models, DEFAULT_MODEL) : s.model);
  const ttsCfg = async (s: VoiceSettings, token: string, lang: VoiceLang, voice = s.voice): Promise<TtsConfig> =>
    ({ baseUrl: s.baseUrl, model: s.model === AUTO_MODEL ? modelOf(s, (await offer(s, token)).models) : s.model, voice, lang, token });
  const langOf = (s: VoiceSettings): VoiceLang => (s.lang ? (/^(en|english|inggris)/i.test(s.lang) ? "en" : "id") : d.lang());

  async function tts(cfg: TtsConfig, input: string): Promise<Uint8Array<ArrayBuffer>> {
    try {
      return await synthesize(cfg, input, { fetch: d.fetch, signal: abort.signal });
    } catch (err) {
      if (!(err instanceof TtsError) || err.code === "auth" || err.code === "format" || abort.signal.aborted) throw err;
      await Bun.sleep(T.retryMs); // one retry for a network, timeout or 5xx failure
      return await synthesize(cfg, input, { fetch: d.fetch, signal: abort.signal });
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
      for (let i = 0; next; i++) {
        const audio = await next;
        next = i + 1 < parts.length ? fetchPart(i + 1) : null;
        const file = join(dir, `${i}.mp3`);
        writeFileSync(file, audio, { mode: 0o600 });
        await play(file, d.volume());
        rmSync(file, { force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** `here` gives the clip to `onClip` (the asking tab plays it) instead of broadcasting it. */
  async function deliver(where: Exclude<VoiceRoute, "text">, cfg: TtsConfig, text: string, onClip?: (id: string) => void): Promise<void> {
    if (where === "computer") return playSentences(cfg, text);
    const audio = await tts(cfg, text);
    if (where === "browser" && onClip) return onClip(clips.put(audio));
    if (where === "browser") return d.toBrowser({ id: clips.put(audio), text, at: now() });
    await d.telegram.sendVoice(new Blob([audio], { type: "audio/mpeg" }), text);
  }

  /** Runs one delivery with the failure rules; true when it was spoken. */
  async function guarded(where: Exclude<VoiceRoute, "text">, cfg: TtsConfig, text: string, onClip?: (id: string) => void): Promise<boolean> {
    spoken.push(now()); // a failed attempt counts too, so a broken player or server is not retried without end
    try {
      await deliver(where, cfg, text, onClip);
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 200) : "voice failed";
      lastKind = err instanceof TtsError ? err.code : null;
      d.log(`voice: ${where} failed: ${lastError}`);
      if (err instanceof TtsError && err.code === "auth") {
        pausedUntil = now() + T.authPauseMs;
        say(AUTH_NOTICE);
      } else if (++fails >= FAILS_BEFORE_PAUSE) {
        pausedUntil = now() + T.failPauseMs;
        fails = 0;
        say(DOWN_NOTICE);
      }
      return false;
    }
    fails = 0;
    lastError = null;
    lastKind = null;
    lastSpokenAt = now();
    say(null);
    return true;
  }

  async function routeNow(s: VoiceSettings): Promise<VoiceRoute> {
    const facts: PresenceFacts = { ...(await probe()), webSeenAt, browserAt, telegramAt: d.telegram.ownerActiveAt() };
    return route(facts, s, { now: now(), quiet: d.quiet(), telegram: d.telegram.sendable(), canPlay: canPlay() });
  }

  async function process(batch: VoiceItem[]): Promise<void> {
    const s = d.settings();
    if (disposed || !s.enabled || s.addressProblem || now() < pausedUntil || perHour() >= s.maxPerHour) return;
    const items = batch.filter((i) => now() - i.at < T.staleMs);
    const token = items.length ? await d.token() : null;
    if (!token) return; // no token: nothing runs; Settings shows how to set it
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
    const offered = token && !s.addressProblem ? await offer(s, token) : { voices: [...FALLBACK_VOICES], models: [] };
    const presence = await probe();
    return { running: true, enabled: s.enabled, token: token !== null, route: await routeNow(s), presence, lastSpokenAt, lastError: s.addressProblem ? ADDRESS_PROBLEM_TEXT : lastError, lastErrorKind: s.addressProblem ? null : lastKind, spokenThisHour: perHour(), browser: tabReady(), voices: offered.voices, models: offered.models, model: modelOf(s, offered.models) };
  };

  // Owner-only is enforced at the API (managers cannot reach this verb). Here it counts toward the hourly cap and keeps
  // quiet hours unless the owner names a place.
  const test = async (a: { where?: string }): Promise<VoiceTestResult> => {
    const s = d.settings();
    const t0 = now();
    if (t0 - lastTest < T.testGapMs) return { ok: false, ms: 0, error: "A test just ran. Wait a few seconds." };
    /** A refused test is recorded as the last problem, so Settings shows it. */
    const refuse = (error: string) => { lastError = error; lastKind = null; return { ok: false, ms: 0, error }; };
    const explicit = a.where === "computer" || a.where === "browser" || a.where === "telegram" || a.where === "here";
    if (s.addressProblem) return refuse(ADDRESS_PROBLEM_TEXT);
    if (perHour() >= s.maxPerHour) return refuse("The hourly voice limit is reached");
    if (d.quiet() && !explicit) return refuse("It is quiet hours; pick a place to test");
    lastTest = t0;
    const token = await d.token();
    const want = explicit ? (a.where as VoiceTestWhere) : s.where;
    const where = want === "auto" ? (tabReady() ? "browser" : canPlay() || !s.telegram ? "computer" : "telegram") : want;
    if (!token) return refuse("No speech key is stored yet");
    if (where === "telegram" && !d.telegram.sendable()) return refuse("Telegram is not ready to send a voice note");
    if (where === "computer" && !canPlay()) return refuse("This computer cannot play sound right now");
    if (where === "browser" && !tabReady()) return refuse("No open browser tab is ready to play sound");
    const lang = langOf(s);
    let ok = false;
    let id: string | undefined;
    const cfg = await ttsCfg(s, token, lang);
    chain = chain.then(async () => void (ok = where === "here" ? await guarded("browser", cfg, TEST_SPEECH[lang], (c) => void (id = c)) : await guarded(where, cfg, TEST_SPEECH[lang])));
    await chain;
    return ok ? { ok, ms: now() - t0, ...(id ? { id } : {}) } : { ok, ms: now() - t0, error: lastError ?? "The test did not play", ...(lastKind ? { kind: lastKind } : {}) };
  };

  /** One short sample in `voice` for the asking tab. Not a spoken update: no hourly cap, no last-problem record. */
  const preview = async (a: { voice?: string }): Promise<VoiceTestResult> => {
    const s = d.settings();
    const t0 = now();
    const voice = typeof a?.voice === "string" ? a.voice.trim() : "";
    if (!voice || voice.length > 64) return { ok: false, ms: 0, error: "Pick a voice to preview" };
    if (t0 - lastPreview < T.previewGapMs) return { ok: false, ms: 0, error: "A preview just played. Wait a moment." };
    if (s.addressProblem) return { ok: false, ms: 0, error: ADDRESS_PROBLEM_TEXT };
    const token = await d.token();
    if (!token) return { ok: false, ms: 0, error: "No speech key is stored yet" };
    lastPreview = t0;
    const lang = langOf(s);
    try {
      const audio = await synthesize(await ttsCfg(s, token, lang, voice), PREVIEW_SPEECH[lang], { fetch: d.fetch, signal: abort.signal });
      return { ok: true, ms: now() - t0, id: clips.put(audio) };
    } catch (err) {
      return { ok: false, ms: now() - t0, error: err instanceof Error ? err.message.slice(0, 200) : "The preview did not play", ...(err instanceof TtsError ? { kind: err.code } : {}) };
    }
  };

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
      "voice.test": test,
      "voice.preview": preview,
      "voice.seen": async (a) => {
        if (a?.input !== false) webSeenAt = now();
        if (a?.visible && a.audio) browserAt = now();
        return {};
      },
      "voice.clip": async (a) => {
        const audio = typeof a?.id === "string" ? clips.get(a.id) : null;
        return audio ? Buffer.from(audio).toString("base64") : null;
      },
    },
    clip: (id) => clips.get(id),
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
