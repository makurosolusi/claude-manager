import { readFileSync } from "node:fs";
import { writeSecretFile } from "../claude/connection.file.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { turnReply } from "../telegram/telegram.relay.ts";
import { ADDRESS_PROBLEM_TEXT, type VoiceSettings } from "./voice.config.ts";
import { NO_KEY_WHY, SPEAK_MAX_CHARS, type Explicit } from "./voice.explicit.ts";
import { plainLang } from "./voice.plain.ts";
import type { RepliesState, ReplyMode, SamplesResult, SpeakResult, VoiceLang, VoiceModeEvent, VoiceScope } from "./voice.types.ts";
import type { VoiceVerbs } from "./voice.verbs.types.ts";
import { voiceSwitch } from "./voice.words.ts";

// Voice replies: the owner asks a manager to answer aloud ("bacakan", "voice mode") and to stop ("pakai teks"). Kept per
// conversation (each manager's dashboard chat, and the Telegram chat), saved to disk, switched off after a quiet stretch.
// Every request a manager makes works only while the owner wrote to it in the last FRESH_MS.

/** The owner wrote to that manager this recently: speech on request may run. */
export const FRESH_MS = 15 * 60_000;
/** Voice replies switch off after this long with no owner message in that conversation. */
export const REPLIES_IDLE_MS = 6 * 3_600_000;
/** `speak`: one per manager per this long. */
export const SPEAK_GAP_MS = 5000;
const SWEEP_MS = 60_000;

type Line = "on" | "onNoKey" | "off" | "idle";
const LINES: Record<VoiceLang, Record<Line, string>> = {
  id: {
    on: 'Oke, balasan suara aktif. Bilang "pakai teks" untuk berhenti.',
    onNoKey: "Balasan suara aktif, tapi kunci suara belum ada: tambahkan di Settings › Notifications › Manager voice.",
    off: "Oke, balasan teks saja.",
    idle: "Balasan suara mati sendiri setelah 6 jam tanpa pesan.",
  },
  en: {
    on: 'Voice replies on. Say "text only" to stop.',
    onNoKey: "Voice replies on, but there is no speech key yet: add it in Settings › Notifications › Manager voice.",
    off: "Voice replies off.",
    idle: "Voice replies switched off after 6 hours without a message.",
  },
};

export interface RepliesDeps {
  /** The engine's speech on request; undefined while the voice is not running. */
  explicit: () => Explicit | undefined;
  settings: () => VoiceSettings;
  token: () => Promise<string | null>;
  /** The owner's language, for the lines this module writes on its own. */
  lang: () => VoiceLang;
  /** Quiet hours or sleep mode: replies to turns he did not start stay silent then. */
  quiet: () => boolean;
  /** False for a manager the registry no longer has (dropped when the file loads). */
  known: (managerId: string) => boolean;
  /** Saves the manager voice (`voice.voice`). */
  setVoice: (voice: string) => Promise<void>;
  /** Sends a `voiceMode` event to every tab. */
  emit: (e: VoiceModeEvent) => void;
  /** A line for the Telegram chat when its voice replies switch off by themselves. */
  tell?: (line: string) => void;
  /** `<appDir>/voice/replies.json`. */
  file: string;
  log: (line: string) => void;
  now?: () => number;
}

type Handlers = { [K in "voice.speak" | "voice.replies" | "voice.samples" | "voice.use"]: (a: VoiceVerbs[K]["args"]) => Promise<VoiceVerbs[K]["result"]> };
export interface VoiceReplies {
  /**
   * The owner's own message to `managerId` (never agent, peer or forwarded text): opens the window and may flip the mode.
   * `dictated`: he spoke it into the chat mic, which turns spoken replies on like a voice note (unless the words turn them off).
   * `line` = what to tell him.
   */
  ownerText(managerId: string, text: string, scope: VoiceScope, dictated?: boolean): { flip: "on" | "off" | null; line: string | null };
  /** Host events: finished turns of a conversation with voice replies on are spoken. */
  onEvent(e: { type: string; managerId?: string; ev?: unknown; status?: unknown }): void;
  handlers: Handlers;
  state(): Promise<RepliesState>;
  dispose(): void;
}

interface Turn { scope: VoiceScope | null; owner: boolean; msgs: string[]; spoke: boolean }

const modeOf = (v: unknown): ReplyMode | null => {
  const m = v as Partial<ReplyMode> | null;
  return m && m.on === true && typeof m.at === "number" && (m.by === "owner" || m.by === "manager") ? { on: true, at: m.at, by: m.by } : null;
};

export function createVoiceReplies(d: RepliesDeps): VoiceReplies {
  const now = d.now ?? Date.now;
  const web = new Map<string, ReplyMode>();
  let telegram: ReplyMode | null = null;
  /** When and where the owner last wrote to each manager. */
  const owner = new Map<string, { at: number; scope: VoiceScope }>();
  /** The manager the owner last wrote to on Telegram: its own follow-ups go there too. */
  let telegramManager: string | null = null;
  const turns = new Map<string, Turn>();
  const lastSpeak = new Map<string, number>();
  let ready = { ready: false, why: NO_KEY_WHY as string | null };

  try {
    const raw = JSON.parse(readFileSync(d.file, "utf8")) as { version?: unknown; web?: Record<string, unknown>; telegram?: unknown };
    if (raw.version === 1) {
      for (const [id, v] of Object.entries(raw.web ?? {})) {
        const m = modeOf(v);
        if (m && d.known(id)) web.set(id, m);
      }
      telegram = modeOf(raw.telegram);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") d.log(`voice replies: ${d.file} unreadable, all off: ${(err as Error).message}`);
  }

  const save = () => {
    try {
      writeSecretFile(d.file, JSON.stringify({ version: 1, web: Object.fromEntries(web), telegram }));
    } catch (err) {
      d.log(`voice replies: not saved: ${(err as Error).message}`);
    }
  };
  async function refreshReady() {
    const s = d.settings();
    ready = s.addressProblem ? { ready: false, why: ADDRESS_PROBLEM_TEXT } : (await d.token().catch(() => null)) ? { ready: true, why: null } : { ready: false, why: NO_KEY_WHY };
    return ready;
  }
  void refreshReady();
  const modeIn = (scope: VoiceScope, id: string | null) => (scope === "telegram" ? telegram : id ? (web.get(id) ?? null) : null);
  const fresh = (id: string | undefined) => {
    const o = id ? owner.get(id) : undefined;
    return o && now() - o.at < FRESH_MS ? o : null;
  };

  function set(scope: VoiceScope, id: string | null, on: boolean, by: ReplyMode["by"], reason?: "idle") {
    const mode: ReplyMode = { on: true, at: now(), by };
    if (scope === "telegram") telegram = on ? mode : null;
    else if (on) web.set(id!, mode);
    else web.delete(id!);
    save();
    d.emit({ type: "voiceMode", id: crypto.randomUUID(), managerId: scope === "web" ? id : null, scope, on, ready: ready.ready, at: now(), ...(reason ? { reason } : {}) });
  }
  function sweep() {
    const t = now();
    for (const [id, m] of web) if (t - m.at >= REPLIES_IDLE_MS) set("web", id, false, m.by, "idle");
    if (telegram && t - telegram.at >= REPLIES_IDLE_MS) {
      set("telegram", null, false, telegram.by, "idle");
      d.tell?.(LINES[d.lang()].idle);
    }
  }
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref?.();

  async function state(): Promise<RepliesState> {
    sweep();
    const r = await refreshReady();
    return { web: Object.fromEntries(web), telegram, ready: r.ready, why: r.why };
  }

  function speakReply(managerId: string, t: Turn) {
    const text = turnReply(t.msgs).trim();
    const x = d.explicit();
    if (!text || t.spoke || !x) return;
    const isOwnerTurn = t.owner && t.scope !== null && fresh(managerId) !== null;
    const where: VoiceScope[] = isOwnerTurn
      ? modeIn(t.scope!, managerId) ? [t.scope!] : []
      : d.quiet() ? [] : [...(web.has(managerId) ? ["web" as const] : []), ...(telegram && telegramManager === managerId ? ["telegram" as const] : [])];
    for (const scope of where) {
      void x.speak(text, scope, { summarize: true, managerId }).then(
        (r) => r.spoken || d.log(`voice replies: ${managerId} reply not spoken: ${r.why ?? "unknown"}`),
        (err) => d.log(`voice replies: ${managerId} reply failed: ${(err as Error).message}`),
      );
    }
  }

  const handlers: Handlers = {
    "voice.speak": async (a): Promise<SpeakResult> => {
      const o = fresh(a?.managerId);
      if (!o) return { spoken: false, where: null, why: "speak works only while the owner is talking to this manager (he wrote in the last 15 minutes)" };
      const x = d.explicit();
      if (!x) return { spoken: false, where: null, why: "the voice is not running" };
      const text = typeof a.text === "string" ? a.text.slice(0, SPEAK_MAX_CHARS) : "";
      if (!text.trim()) return { spoken: false, where: null, why: "give the text to speak" };
      if (now() - (lastSpeak.get(a.managerId) ?? -Infinity) < SPEAK_GAP_MS) return { spoken: false, where: null, why: "one speak every 5 seconds" };
      lastSpeak.set(a.managerId, now());
      const turn = turns.get(a.managerId);
      if (turn) turn.spoke = true; // this turn's reply is not spoken again
      return x.speak(text, o.scope, { managerId: a.managerId });
    },
    "voice.replies": async (a) => {
      if (typeof a?.on !== "boolean") return state();
      const id = a.managerId ?? null;
      const scope: VoiceScope = a.scope ?? (id ? (owner.get(id)?.scope ?? "web") : "web");
      if (scope === "web" && !id) throw new Error("voice.replies: a managerId is needed for a dashboard conversation");
      if (a.on && !(id && fresh(id))) throw new Error("voice replies turn on only while the owner is talking to this manager (he wrote in the last 15 minutes)");
      if (a.on && scope === "telegram") telegramManager = id;
      if (a.on || modeIn(scope, id)) set(scope, id, a.on, a.by === "owner" ? "owner" : "manager");
      return state();
    },
    "voice.samples": async (a): Promise<SamplesResult> => {
      const o = fresh(a?.managerId);
      if (!o) return { samples: [], where: null, why: "samples play only while the owner is talking to this manager (he wrote in the last 15 minutes)" };
      const x = d.explicit();
      if (!x) return { samples: [], where: null, why: "the voice is not running" };
      return x.samples(o.scope, typeof a.match === "string" ? a.match.slice(0, 200) : undefined);
    },
    "voice.use": async (a) => {
      if (!fresh(a?.managerId)) throw new Error("voice.use: only while the owner is talking to this manager (he wrote in the last 15 minutes)");
      const voice = typeof a.voice === "string" ? a.voice.trim() : "";
      const offered = (await d.explicit()?.voices()) ?? [];
      if (!offered.some((v) => v.id === voice)) throw new Error(`voice.use: the speech server has no voice "${voice.slice(0, 64)}"; pick one from voice samples`);
      await d.setVoice(voice);
      return { voice };
    },
  };

  return {
    ownerText(managerId, text, scope, dictated = false) {
      owner.set(managerId, { at: now(), scope });
      if (scope === "telegram") telegramManager = managerId;
      const current = modeIn(scope, managerId);
      if (current) current.at = now(); // he is still here: the idle switch-off counts from now
      void refreshReady();
      const flip = voiceSwitch(text) ?? (dictated && !current ? "on" : null);
      if (!flip) {
        if (current) save();
        return { flip, line: null };
      }
      const L = LINES[plainLang(text)];
      if (flip === "off") {
        if (current) set(scope, managerId, false, "owner");
        return { flip, line: L.off };
      }
      set(scope, managerId, true, "owner");
      return { flip, line: ready.ready ? L.on : L.onNoKey };
    },
    onEvent(e) {
      const id = e.managerId;
      if (!id) return;
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) return void turns.delete(id);
      if (e.type !== "ev" || !e.ev || typeof e.ev !== "object") return;
      const ev = e.ev as { type?: string; text?: unknown; isError?: unknown; subtype?: unknown };
      if (ev.type === "user" && typeof ev.text === "string") {
        const tg = ev.text.startsWith(TELEGRAM_LABEL);
        const fwd = ev.text.startsWith(FORWARDED_LABEL);
        turns.set(id, { scope: tg || fwd ? "telegram" : "web", owner: tg || (!fwd && !isDeliveredPrompt(ev.text)), msgs: [], spoke: false });
      } else if (ev.type === "message" && typeof ev.text === "string" && ev.text.trim()) {
        if (!turns.has(id)) turns.set(id, { scope: null, owner: false, msgs: [], spoke: false }); // a turn it started by itself
        turns.get(id)!.msgs.push(ev.text.trim());
      } else if (ev.type === "turn_end") {
        const t = turns.get(id);
        turns.delete(id);
        sweep();
        if (t && ev.isError !== true && ev.subtype !== "interrupted") speakReply(id, t);
      }
    },
    handlers,
    state,
    dispose: () => clearInterval(timer),
  };
}
