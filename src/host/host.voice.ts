import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { claudeCmd } from "../claude/claude.bin.ts";
import { applyConfig } from "../config/config.apply.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import type { RecSteps } from "../notes/notes.rec.host.ts";
import { writeSummary } from "../notes/notes.rec.summary.ts";
import { priceNow, type RecTextDeps, writeText } from "../notes/notes.rec.text.ts";
import { inQuietHours, telegramSettings } from "../telegram/telegram.config.ts";
import { localHere } from "../speech/local/local.here.ts";
import { fetchInUse, IN_USE_MS, type LocalFiles, localFiles } from "../speech/local/local.ready.ts";
import { choiceOf, customOpen, hereFirst, ownLang, speechSettings } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { providerKey } from "../speech/speech.keys.ts";
import { type MacVoice, systemMacVoice } from "../speech/speech.mac.ts";
import { type ModelsDeps, providerModels } from "../speech/speech.models.fetch.ts";
import { pickFor } from "../speech/speech.pick.ts";
import { anySpeakKey, type SpeakPick } from "../speech/speech.speak.ts";
import type { SpeechProviderId, UsageRow } from "../speech/speech.types.ts";
import { liveCapUsd } from "../speech/speech.live.config.ts";
import { capReached } from "../speech/speech.live.meter.ts";
import { appendUsage, monthRows, readUsage } from "../speech/speech.usage.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { startVoice, type BrowserClip, type VoiceDeps, type VoiceHost, type VoiceTelegram } from "../voice/voice.host.ts";
import { createVoiceReplies, type RepliesDeps, type VoiceReplies } from "../voice/voice.replies.ts";
import type { VoiceModeEvent } from "../voice/voice.types.ts";
import type { ManagerRecord } from "./host.types.ts";

// Starts the manager voice inside the host (T-696 step C). Never throws: a broken voice must not stop the host.

export interface StartVoiceFor {
  /** The registry's list. */
  list: () => ManagerRecord[];
  /** When the owner last wrote on Telegram (he is reading there); late-bound, because Telegram starts before the voice but may be off. */
  telegram: () => VoiceTelegram | undefined;
  sleeping: () => boolean;
  /** True while a conversation is being recorded (notes.rec.host.ts): nothing may be spoken into it. */
  recording?: () => boolean;
  claudeBin: string;
  notice: (code: string, message: string) => void;
  withdraw: (code: string) => void;
  toBrowser: (clip: BrowserClip) => void;
  log: (line: string) => void;
  /** Test seams: the token read, the other speaking keys' read and the engine. */
  token?: () => Promise<string | null>;
  vault?: (name: string) => Promise<string | null>;
  builtIn?: MacVoice | null;
  start?: (d: VoiceDeps) => VoiceHost;
  soon?: { files?: LocalFiles; rows?: (since: number) => Promise<UsageRow[]>; afterMs?: number };
}
/** How long after its start the host looks whether voice files are missing. */
const FILES_SOON_MS = 60_000;

export const VOICE_NOTICE_CODE = "voice";
const MONTH_MS = 31 * 24 * 60 * 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A voice that could not start: the verbs still answer, so Settings says why instead of "after the next update". */
export function stoppedVoice(reason: string): VoiceHost {
  const no = { ok: false, ms: 0, error: reason };
  return {
    offerItem: () => {},
    onCard: () => {},
    handlers: {
      "voice.status": async () => ({ running: false, reason, enabled: false, token: false, route: "text", presence: { hidIdleMs: null, locked: null, mediaAwake: false }, lastSpokenAt: null, lastError: null, lastErrorKind: null, spokenThisHour: 0, browser: false, voices: [], models: [], model: "" }),
      "voice.test": async () => no,
      "voice.preview": async () => no,
      "voice.seen": async () => ({}),
      "voice.clip": async () => null,
      "voice.stop": async () => ({ stopped: false }),
    },
    clip: () => null,
    makeAudio: async () => ({ why: reason }),
    flush: async () => {},
    dispose: () => {},
  };
}

/**
 * The model and voice provider `id` speaks `lang` with: the owner's choice or the recommended one from its live list
 * (speech.pick.ts `pickFor`); null skips the provider (no voice for `lang`, or no list and no choice).
 */
export async function speakPickOf(c: Config, id: SpeechProviderId, lang: string, key: string, log?: (line: string) => void, o: Pick<ModelsDeps, "base" | "fetch"> = {}): Promise<SpeakPick | null> {
  const { models, list } = await providerModels(id, "speak", { config: c, key: () => key, log, ...o });
  const p = pickFor(c, id, "speak", lang, list.state === "failed" || list.state === "no-address" || !models.length ? null : models);
  if (!p?.voice) return null;
  return { model: p.model, voice: p.voice, price: p.price, ...(p.format ? { format: p.format } : {}), ...(p.maxChars ? { maxChars: p.maxChars } : {}) };
}

/** The text, the summary and the price of a recording (notes.rec.host.ts), with the owner's config, keys, usage ledger and Claude Code. */
export function recordingSteps(o: { claudeBin: string; log: (line: string) => void }): Required<Pick<RecSteps, "writeText" | "writeSummary" | "price">> {
  const text: RecTextDeps = {
    config: loadConfigSync, key: (id) => providerKey(id, {}, readVaultValue), health: new SpeechHealth(), usage: (row) => appendUsage(row), rows: (since) => readUsage(since), log: o.log,
  };
  return {
    writeText: (rec, signal) => writeText(rec, { ...text, signal }),
    writeSummary: (rec, signal) => writeSummary(rec, { config: loadConfigSync, claudeBin: o.claudeBin, log: o.log, signal }),
    price: () => priceNow(text),
  };
}

/** A while after the host started: fetches the voice files of this computer that the owner's own use needs, so he doesn't wait for them later. */
function fetchFilesSoon(log: (line: string) => void, vault: (name: string) => Promise<string | null>, o: NonNullable<StartVoiceFor["soon"]> = {}): void {
  const run = async () => {
    try {
      if (!localHere()) return;
      const c = loadConfigSync();
      const rows = await (o.rows ?? readUsage)(Date.now() - IN_USE_MS);
      // Only for a role this computer is really first in: where a service goes first, its files are fetched when it has to step in.
      const first = new Set<string>();
      for (const role of ["listen", "speak"] as const) {
        if (!rows.some((r) => r.role === role)) continue; // unused: no key needs to be read
        const order = speechSettings(c)[role];
        const keys = new Map(await Promise.all(order.map(async (id) => [id, await providerKey(id, c, vault)] as const)));
        if (hereFirst(c, role, (id) => !!keys.get(id), order)) first.add(role);
      }
      fetchInUse(rows.filter((r) => first.has(r.role)), ownLang(c), o.files ?? localFiles, log);
    } catch (err) {
      log(`speech: whether this computer needs its voice files is not known: ${msg(err)}`);
    }
  };
  setTimeout(() => void run(), o.afterMs ?? FILES_SOON_MS).unref();
}

/** The voice, on every machine (a node too: the owner sits at whichever one he uses). When starting fails (logged), a stand-in whose status says why. */
export function startVoiceFor(o: StartVoiceFor): VoiceHost {
  const vault = o.vault ?? (o.token ? async () => null : readVaultValue); // a test that fakes the token has no other keys
  fetchFilesSoon((line) => o.log(`voice: ${line}`), vault, o.soon);
  try {
    const config = () => loadConfigSync();
    const nameOf = (id: string | null) => {
      const m = id === null ? undefined : o.list().find((r) => r.id === id);
      return m?.name || (m ? m.cwd.split("/").filter(Boolean).pop() ?? m.id.slice(0, 8) : "manager");
    };
    return (o.start ?? startVoice)({
      settings: () => voiceSettings(config()),
      token: o.token ?? (() => providerKey("server", config(), vault)),
      lang: () => pickLang(managersSettings(config()).settings.ownerLanguage, ""),
      quiet: () => o.sleeping() || o.recording?.() === true || inQuietHours(telegramSettings(config()), new Date()),
      telegram: { ownerActiveAt: () => o.telegram()?.ownerActiveAt() ?? null, speakNote: async (text) => o.telegram()?.speakNote?.(text) ?? "Telegram is not running" },
      toBrowser: o.toBrowser,
      nameOf,
      isChat: (id) => o.list().some((r) => r.id === id && r.mode === "chat"),
      notice: (text) => o.notice(VOICE_NOTICE_CODE, text),
      withdraw: () => o.withdraw(VOICE_NOTICE_CODE),
      log: (line) => o.log(`voice: ${line}`),
      claudeBin: claudeCmd(o.claudeBin),
      model: config().tiers.basic,
      // the month's speaking, live sessions and recordings together, as the recording cap counts them plus the speaking rows
      monthCapReached: async () => {
        const now = Date.now();
        const mine = monthRows(await readUsage(now - MONTH_MS), now).filter((r) => r.role === "speak" || r.role === "live" || r.rec);
        return capReached(mine.reduce((n, r) => n + (r.usd ?? r.countedUsd ?? 0), 0), liveCapUsd(config()));
      },
      volume: () => managersSettings(config()).settings.soundVolume,
      speech: {
        order: () => speechSettings(config()).speak, key: (id) => providerKey(id, config(), vault), usage: (row) => appendUsage(row),
        pick: (id, lang, key) => speakPickOf(config(), id, lang, key, (line) => o.log(`voice: ${line}`)),
        customOpen: () => customOpen(config()),
        primary: () => choiceOf(config(), "speak").primary,
        builtIn: o.builtIn !== undefined ? o.builtIn : o.token ? null : systemMacVoice(), // a test with a fake token never runs say
      },
    });
  } catch (err) {
    o.log(`voice: not started, updates stay text only: ${msg(err)}`);
    return stoppedVoice(`The voice could not start: ${msg(err)}`.slice(0, 200));
  }
}

export interface StartRepliesFor {
  /** The running voice (late-bound: it starts after the dispatch and Telegram deps are built). */
  voice: () => VoiceHost | undefined;
  list: () => ManagerRecord[];
  sleeping: () => boolean;
  /** As in StartVoiceFor; it silences the replies to the owner's own turns too, which quiet hours do not. */
  recording?: () => boolean;
  /** Sends a `voiceMode` event to every tab. */
  emit: (e: VoiceModeEvent) => void;
  log: (line: string) => void;
  /** Test seams: the token read and the state file. */
  token?: () => Promise<string | null>;
  file?: string;
  now?: () => number;
}

/** `<appDir>/voice/replies.json`: which conversations have voice replies on. */
export const repliesFile = () => join(appDir(), "voice", "replies.json");

/** Voice replies (switched by the owner's own words); undefined when they could not start (logged), the host runs on. */
export function startRepliesFor(o: StartRepliesFor): VoiceReplies | undefined {
  try {
    const config = () => loadConfigSync();
    const d: RepliesDeps = {
      explicit: () => (o.recording?.() ? undefined : o.voice()?.explicit),
      settings: () => voiceSettings(config()),
      // ready when any speaking provider has a key, or this machine has its own voice ("" = no key)
      token: o.token ?? (async () => (await anySpeakKey(speechSettings(config()).speak, readVaultValue, config())) ?? (systemMacVoice() ? "" : null)),
      quiet: () => o.sleeping() || inQuietHours(telegramSettings(config()), new Date()),
      known: (id) => o.list().some((r) => r.id === id),
      setVoice: async (voice) => void (await applyConfig((c) => ({ ...c, voice: { ...c.voice, voice } }), { skipUnchanged: true })),
      emit: o.emit,
      file: o.file ?? repliesFile(),
      log: (line) => o.log(`voice: ${line}`),
      ...(o.now ? { now: o.now } : {}),
    };
    return createVoiceReplies(d);
  } catch (err) {
    o.log(`voice: voice replies not started: ${msg(err)}`);
    return undefined;
  }
}
