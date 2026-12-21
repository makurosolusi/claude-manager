import { claudeCmd } from "../claude/claude.bin.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { managersSettings } from "../config/config.managers.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { inQuietHours, telegramSettings } from "../telegram/telegram.config.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { TTS_TOKEN_SECRET, voiceSettings } from "../voice/voice.config.ts";
import { startVoice, type BrowserClip, type VoiceDeps, type VoiceHost, type VoiceTelegram } from "../voice/voice.host.ts";
import type { ManagerRecord } from "./host.types.ts";

// Starts the manager voice inside the host (T-696 step C). Never throws: a broken voice must not stop the host.

export interface StartVoiceFor {
  /** The registry's list. */
  list: () => ManagerRecord[];
  /** The Telegram host's voice hooks; late-bound, because Telegram starts before the voice but may be off. */
  telegram: () => VoiceTelegram | undefined;
  sleeping: () => boolean;
  claudeBin: string;
  notice: (code: string, message: string) => void;
  withdraw: (code: string) => void;
  toBrowser: (clip: BrowserClip) => void;
  log: (line: string) => void;
  /** Test seams: the role check, the token read and the engine. */
  isNode?: () => boolean;
  token?: () => Promise<string | null>;
  start?: (d: VoiceDeps) => VoiceHost;
}

export const VOICE_NOTICE_CODE = "voice";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The running voice, or undefined on a node machine or when starting it failed (logged). */
export function startVoiceFor(o: StartVoiceFor): VoiceHost | undefined {
  try {
    if ((o.isNode ?? (() => readRole()?.role === "node"))()) return undefined;
    const config = () => loadConfigSync();
    const off: VoiceTelegram = { sendable: () => false, sendVoice: () => Promise.reject(new Error("telegram is not running")), ownerActiveAt: () => null };
    const nameOf = (id: string | null) => {
      const m = id === null ? undefined : o.list().find((r) => r.id === id);
      return m?.name || (m ? m.cwd.split("/").filter(Boolean).pop() ?? m.id.slice(0, 8) : "manager");
    };
    return (o.start ?? startVoice)({
      settings: () => voiceSettings(config()),
      token: o.token ?? (() => readVaultValue(TTS_TOKEN_SECRET)),
      lang: () => pickLang(managersSettings(config()).settings.ownerLanguage, ""),
      quiet: () => o.sleeping() || inQuietHours(telegramSettings(config()), new Date()),
      telegram: { sendable: () => (o.telegram() ?? off).sendable(), sendVoice: (a, c) => (o.telegram() ?? off).sendVoice(a, c), ownerActiveAt: () => (o.telegram() ?? off).ownerActiveAt() },
      toBrowser: o.toBrowser,
      nameOf,
      isChat: (id) => o.list().some((r) => r.id === id && r.mode === "chat"),
      notice: (text) => o.notice(VOICE_NOTICE_CODE, text),
      withdraw: () => o.withdraw(VOICE_NOTICE_CODE),
      log: (line) => o.log(`voice: ${line}`),
      claudeBin: claudeCmd(o.claudeBin),
      model: config().tiers.basic,
      volume: () => managersSettings(config()).settings.soundVolume,
    });
  } catch (err) {
    o.log(`voice: not started, updates stay text only: ${msg(err)}`);
    return undefined;
  }
}
