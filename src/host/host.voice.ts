import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { claudeCmd } from "../claude/claude.bin.ts";
import { applyConfig } from "../config/config.apply.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import type { RecPrice } from "../notes/notes.rec.types.ts";
import { inQuietHours, telegramSettings } from "../telegram/telegram.config.ts";
import { SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { speechSettings } from "../speech/speech.config.ts";
import { accessOf, type ModelsDeps, providerModels } from "../speech/speech.models.fetch.ts";
import { pickFor, priceUsd } from "../speech/speech.pick.ts";
import { anySpeakKey, type SpeakPick } from "../speech/speech.speak.ts";
import type { SpeechProviderId } from "../speech/speech.types.ts";
import { appendUsage } from "../speech/speech.usage.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { TTS_TOKEN_SECRET, voiceSettings } from "../voice/voice.config.ts";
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
  start?: (d: VoiceDeps) => VoiceHost;
}

export const VOICE_NOTICE_CODE = "voice";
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

/** An hour of listening with the provider that would be used now: the first in the order with an address, a key and a model. Null = none. */
export async function listenPrice(log?: (line: string) => void, o: Pick<ModelsDeps, "base" | "fetch"> & { config?: Config; vault?: (name: string) => Promise<string | null> } = {}): Promise<RecPrice | null> {
  const c = o.config ?? loadConfigSync();
  const deps: ModelsDeps = { config: c, key: (id) => (o.vault ?? readVaultValue)(SPEECH_PROVIDERS[id].keyName), log, ...(o.base ? { base: o.base } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) };
  for (const id of speechSettings(c).listen) {
    const access = await accessOf(id, deps);
    if (!access.base || !access.key) continue;
    const { models } = await providerModels(id, "listen", deps);
    const pick = pickFor(c, id, "listen", pickLang(managersSettings(c).settings.ownerLanguage, ""), models.length ? models : null);
    if (pick) return { provider: SPEECH_PROVIDERS[id].name, usdPerHour: priceUsd(pick.price, { seconds: 3600 }) };
  }
  return null;
}

/** The voice, on every machine (a node too: the owner sits at whichever one he uses). When starting fails (logged), a stand-in whose status says why. */
export function startVoiceFor(o: StartVoiceFor): VoiceHost {
  try {
    const config = () => loadConfigSync();
    const vault = o.vault ?? (o.token ? async () => null : readVaultValue); // a test that fakes the token has no other keys
    const nameOf = (id: string | null) => {
      const m = id === null ? undefined : o.list().find((r) => r.id === id);
      return m?.name || (m ? m.cwd.split("/").filter(Boolean).pop() ?? m.id.slice(0, 8) : "manager");
    };
    return (o.start ?? startVoice)({
      settings: () => voiceSettings(config()),
      token: o.token ?? (() => readVaultValue(TTS_TOKEN_SECRET)),
      lang: () => pickLang(managersSettings(config()).settings.ownerLanguage, ""),
      quiet: () => o.sleeping() || o.recording?.() === true || inQuietHours(telegramSettings(config()), new Date()),
      telegram: { ownerActiveAt: () => o.telegram()?.ownerActiveAt() ?? null },
      toBrowser: o.toBrowser,
      nameOf,
      isChat: (id) => o.list().some((r) => r.id === id && r.mode === "chat"),
      notice: (text) => o.notice(VOICE_NOTICE_CODE, text),
      withdraw: () => o.withdraw(VOICE_NOTICE_CODE),
      log: (line) => o.log(`voice: ${line}`),
      claudeBin: claudeCmd(o.claudeBin),
      model: config().tiers.basic,
      volume: () => managersSettings(config()).settings.soundVolume,
      speech: {
        order: () => speechSettings(config()).speak, key: (id) => vault(SPEECH_PROVIDERS[id].keyName), usage: (row) => appendUsage(row),
        pick: (id, lang, key) => speakPickOf(config(), id, lang, key, (line) => o.log(`voice: ${line}`)),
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
      token: o.token ?? (() => anySpeakKey(speechSettings(config()).speak, readVaultValue)), // ready when any speaking provider has a key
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
