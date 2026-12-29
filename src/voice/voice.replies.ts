import { readFileSync } from "node:fs";
import { writeSecretFile } from "../claude/connection.file.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { SAY } from "../speech/speech.listen.ts";
import { NO_TELEGRAM_WHY, SPEAK_MAX_CHARS, type Explicit, type ReplyStream } from "./voice.explicit.ts";
import { plainLang } from "./voice.plain.ts";
import { TurnReader } from "./voice.turn.reader.ts";
import type { RepliesState, ReplyMode, SamplesResult, SpeakResult, VoiceLang, VoiceModeEvent, VoiceScope } from "./voice.types.ts";
import type { VoiceVerbs } from "./voice.verbs.types.ts";
import { voiceSwitch } from "./voice.words.ts";

// Voice replies: the owner asks a manager to answer aloud ("bacakan", "voice mode") and to stop ("pakai teks"). Kept per
// manager's dashboard chat, saved to disk, switched off after a quiet stretch. The Telegram chat has no such mode: its voice notes
// answer his own voice note, a Listen press or `speak` (telegram.voice.send.ts).
// Every request a manager makes works only while the owner wrote to it in the last FRESH_MS.

/** The owner wrote to that manager this recently: speech on request may run. */
export const FRESH_MS = 15 * 60_000;
/** Voice replies switch off after this long with no owner message in that conversation. */
export const REPLIES_IDLE_MS = 6 * 3_600_000;
/** `speak`: one per manager per this long. */
export const SPEAK_GAP_MS = 5000;
const SWEEP_MS = 60_000;

type Line = "on" | "onCant" | "off";
const LINES: Record<VoiceLang, Record<Line, string>> = {
  id: {
    on: 'Oke, balasan suara aktif. Bilang "pakai teks" untuk berhenti.',
    onCant: "Balasan suara aktif, tapi komputer ini tidak bisa berbicara; jawabannya tetap tertulis.",
    off: "Oke, balasan teks saja.",
  },
  en: {
    on: 'Voice replies on. Say "text only" to stop.',
    onCant: "Voice replies on, but this computer can't speak; the answers stay written.",
    off: "Voice replies off.",
  },
};

export interface RepliesDeps {
  /** The engine's speech on request; undefined while the voice is not running. */
  explicit: () => Explicit | undefined;
  /** "" when something on this computer can speak, null when nothing can. */
  token: () => Promise<string | null>;
  /** Quiet hours or sleep mode: replies to turns he did not start stay silent then. */
  quiet: () => boolean;
  /** False for a manager the registry no longer has (dropped when the file loads). */
  known: (managerId: string) => boolean;
  /** Saves the manager voice (`voice.voice`). */
  setVoice: (voice: string) => Promise<void>;
  /** Sends a `voiceMode` event to every tab. */
  emit: (e: VoiceModeEvent) => void;
  /** `<appDir>/voice/replies.json`. */
  file: string;
  log: (line: string) => void;
  now?: () => number;
}

type Handlers = { [K in "voice.speak" | "voice.replies" | "voice.samples" | "voice.use"]: (a: VoiceVerbs[K]["args"]) => Promise<VoiceVerbs[K]["result"]> };
export interface VoiceReplies {
  /**
   * The owner's own message to `managerId` (never agent, peer or forwarded text): opens the window and may flip the mode.
   * `dictated`: he spoke it into the chat mic; that alone changes nothing, only his switch words turn spoken replies on or off.
   * `line` = what to tell him.
   */
  ownerText(managerId: string, text: string, scope: VoiceScope, dictated?: boolean): { flip: "on" | "off" | null; line: string | null };
  /** Host events: every message of a conversation with voice replies on is spoken, as it is written. */
  onEvent(e: { type: string; managerId?: string; ev?: unknown; status?: unknown }): void;
  handlers: Handlers;
  state(): Promise<RepliesState>;
  dispose(): void;
}

interface Turn {
  /** He wrote the message it answers, and where. */
  owner: VoiceScope | null;
  /** The manager used `speak` in it: its messages are not read as well. */
  spoke: boolean;
  /** Its spoken stream, opened at the first message that is read out. */
  reply: ReplyStream | null;
  /** Which of its words are read, each once. */
  reader: TurnReader;
}

const modeOf = (v: unknown): ReplyMode | null => {
  const m = v as Partial<ReplyMode> | null;
  return m && m.on === true && typeof m.at === "number" && (m.by === "owner" || m.by === "manager") ? { on: true, at: m.at, by: m.by } : null;
};

/** The conversations of the saved file with voice replies on; none when there is no file yet. Throws when it can't be read. */
function savedModes(file: string): [string, ReplyMode][] {
  let raw: { version?: unknown; web?: Record<string, unknown> }; // an older file's `telegram` is ignored
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`${file} unreadable: ${(err as Error).message}`, { cause: err });
  }
  return raw.version === 1 ? Object.entries(raw.web ?? {}).flatMap(([id, v]) => (modeOf(v) ? [[id, modeOf(v)!] as [string, ReplyMode]] : [])) : [];
}
/** Whether any conversation has voice replies on, by the saved file. */
export const anyRepliesOn = (file: string): boolean => savedModes(file).length > 0;

export function createVoiceReplies(d: RepliesDeps): VoiceReplies {
  const now = d.now ?? Date.now;
  const web = new Map<string, ReplyMode>();
  /** When and where the owner last wrote to each manager. */
  const owner = new Map<string, { at: number; scope: VoiceScope }>();
  const turns = new Map<string, Turn>();
  /** The replies of each manager still being made or sent, also of turns that are over. */
  const reading = new Map<string, Set<ReplyStream>>();
  const lastSpeak = new Map<string, number>();
  let ready = { ready: false, why: SAY.cantHere as string | null };

  try {
    for (const [id, m] of savedModes(d.file)) if (d.known(id)) web.set(id, m);
  } catch (err) {
    d.log(`voice replies: all off: ${(err as Error).message}`);
  }

  const save = () => {
    try {
      writeSecretFile(d.file, JSON.stringify({ version: 1, web: Object.fromEntries(web) }));
    } catch (err) {
      d.log(`voice replies: not saved: ${(err as Error).message}`);
    }
  };
  async function refreshReady() {
    ready = (await d.token().catch(() => null)) !== null ? { ready: true, why: null } : { ready: false, why: SAY.cantHere };
    return ready;
  }
  void refreshReady();
  /** The Telegram chat never has the voice replies mode. */
  const modeIn = (scope: VoiceScope, id: string | null) => (scope === "web" && id ? (web.get(id) ?? null) : null);
  const fresh = (id: string | undefined) => {
    const o = id ? owner.get(id) : undefined;
    return o && now() - o.at < FRESH_MS ? o : null;
  };

  function set(id: string, on: boolean, by: ReplyMode["by"], reason?: "idle") {
    if (on) web.set(id, { on: true, at: now(), by });
    else {
      web.delete(id);
      hush(id, "voice replies were turned off"); // what is still queued is not read out
    }
    save();
    d.emit({ type: "voiceMode", id: crypto.randomUUID(), managerId: id, scope: "web", on, ready: ready.ready, at: now(), ...(reason ? { reason } : {}) });
  }
  function sweep() {
    const t = now();
    for (const [id, m] of web) if (t - m.at >= REPLIES_IDLE_MS) set(id, false, m.by, "idle");
  }
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref?.();

  async function state(): Promise<RepliesState> {
    sweep();
    const r = await refreshReady();
    return { web: Object.fromEntries(web), ready: r.ready, why: r.why };
  }

  /** Why a message that begins now is not read out; null = it is. Voice replies off is not checked here. His own turn is read in quiet hours too. */
  function silentWhy(managerId: string, t: Turn): string | null {
    if (t.spoke) return "the manager used speak in this turn";
    if (t.owner === "telegram") return "it answers his Telegram message";
    if (!d.explicit()) return "the voice is not running, or a conversation is being recorded";
    return d.quiet() && !(t.owner && fresh(managerId)) ? "quiet hours, sleep mode or a recording" : null;
  }
  /** One line for a message that is not read although voice replies are on; never its words. */
  const logSilent = (managerId: string, why: string) => {
    if (web.has(managerId)) d.log(`voice replies: ${managerId} message not read aloud: ${why}`);
  };
  function openReply(managerId: string, t: Turn): ReplyStream {
    // ownerAt: his send time, for Response speed. A reply he did not ask for (a worker's report) that cuts an older one short says so first.
    const reply = d.explicit()!.openReply("web", managerId, { ownerAt: t.owner ? fresh(managerId)?.at : undefined, bridge: !t.owner, onSilent: (why) => logSilent(managerId, why) });
    const open = reading.get(managerId) ?? new Set();
    reading.set(managerId, open.add(reply));
    void reply.done.then(() => open.delete(reply));
    return reply;
  }
  function newTurn(managerId: string, from: VoiceScope | null): Turn {
    const t: Turn = {
      owner: from, spoke: false, reply: null,
      reader: new TurnReader({
        begin() {
          if (!web.has(managerId)) return false;
          const why = silentWhy(managerId, t);
          if (why !== null) return logSilent(managerId, why), false;
          t.reply ??= openReply(managerId, t);
          return true;
        },
        say: (chunk) => t.reply?.say(chunk),
        next: () => t.reply?.next(),
      }),
    };
    turns.set(managerId, t);
    return t;
  }
  const turnOf = (managerId: string) => turns.get(managerId) ?? newTurn(managerId, null); // none yet: a turn it started by itself
  /** Everything of this manager still being read stops: chunks not spoken yet are dropped. */
  function hush(managerId: string, why: string) {
    for (const reply of reading.get(managerId) ?? []) reply.cancel(why);
    const t = turns.get(managerId);
    if (t) t.reply = null;
    t?.reader.mute();
  }

  const handlers: Handlers = {
    "voice.speak": async (a): Promise<SpeakResult> => {
      const o = fresh(a?.managerId);
      if (!o) return { spoken: false, where: null, why: "speak works only while the owner is talking to this manager (he wrote in the last 15 minutes)" };
      if (a.webOnly && o.scope !== "web") return { spoken: false, where: null, why: "this is spoken in the dashboard only" };
      const x = d.explicit();
      if (!x) return { spoken: false, where: null, why: "the voice is not running" };
      const text = typeof a.text === "string" ? a.text.slice(0, SPEAK_MAX_CHARS) : "";
      if (!text.trim()) return { spoken: false, where: null, why: "give the text to speak" };
      if (now() - (lastSpeak.get(a.managerId) ?? -Infinity) < SPEAK_GAP_MS) return { spoken: false, where: null, why: "one speak every 5 seconds" };
      lastSpeak.set(a.managerId, now());
      const turn = turns.get(a.managerId);
      if (turn) turn.spoke = true; // this turn's reply is not spoken again
      hush(a.managerId, "the manager used speak");
      return x.speak(text, o.scope, { managerId: a.managerId });
    },
    "voice.replies": async (a) => {
      if (typeof a?.on !== "boolean") return state();
      const id = a.managerId ?? null;
      const scope: VoiceScope = a.scope ?? (id ? (owner.get(id)?.scope ?? "web") : "web");
      if (scope === "telegram") {
        if (a.on) throw new Error(NO_TELEGRAM_WHY);
        return state();
      }
      if (!id) throw new Error("voice.replies: a managerId is needed for a dashboard conversation");
      // The owner's own dashboard click (chip, conversation start) needs no recent message; only a manager is held to the window (T-825).
      if (a.on && a.by !== "owner" && !fresh(id)) throw new Error("voice replies turn on only while the owner is talking to this manager (he wrote in the last 15 minutes)");
      if (a.on || modeIn(scope, id)) set(id, a.on, a.by === "owner" ? "owner" : "manager");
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
      if (!offered.some((v) => v.id === voice)) throw new Error(`voice.use: this computer has no voice "${voice.slice(0, 64)}"; pick one from voice samples`);
      await d.setVoice(voice);
      return { voice };
    },
  };

  return {
    ownerText(managerId, text, scope) {
      owner.set(managerId, { at: now(), scope });
      if (scope === "telegram") return { flip: null, line: null }; // no replies mode there: his words switch nothing
      const current = modeIn(scope, managerId);
      if (current) current.at = now(); // he is still here: the idle switch-off counts from now
      void refreshReady();
      const flip = voiceSwitch(text);
      if (!flip) {
        if (current) save();
        return { flip, line: null };
      }
      const L = LINES[plainLang(text)];
      if (flip === "off") {
        if (current) set(managerId, false, "owner");
        return { flip, line: L.off };
      }
      set(managerId, true, "owner");
      return { flip, line: ready.ready ? L.on : L.onCant };
    },
    onEvent(e) {
      const id = e.managerId;
      if (!id) return;
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) {
        turns.get(id)?.reply?.cancel("the manager stopped");
        return void turns.delete(id);
      }
      if (e.type !== "ev" || !e.ev || typeof e.ev !== "object") return;
      const ev = e.ev as { type?: string; text?: unknown; kind?: unknown; msgId?: unknown; isError?: unknown; subtype?: unknown };
      const msgId = typeof ev.msgId === "string" ? ev.msgId : "";
      if (ev.type === "user" && typeof ev.text === "string") {
        const tg = ev.text.startsWith(TELEGRAM_LABEL);
        if (!tg && (ev.text.startsWith(FORWARDED_LABEL) || isDeliveredPrompt(ev.text))) {
          // A worker's report, an app note or another manager's message stops nothing; read in the middle of a turn, it belongs to it.
          if (!turns.has(id)) newTurn(id, null);
          return;
        }
        hush(id, "he wrote a new message"); // what is still queued from the last reply is stale
        newTurn(id, tg ? "telegram" : "web");
      } else if (ev.type === "delta" && ev.kind === "text" && typeof ev.text === "string") {
        turnOf(id).reader.delta(msgId, ev.text);
      } else if (ev.type === "message" && typeof ev.text === "string" && ev.text.trim()) {
        turnOf(id).reader.message(msgId, ev.text);
      } else if (ev.type === "turn_end") {
        const t = turns.get(id);
        if (t && (ev.isError === true || ev.subtype === "interrupted")) t.reply?.cancel("the turn was interrupted or failed");
        else if (t) {
          t.reader.end();
          t.reply?.end();
        }
        turns.delete(id);
        sweep();
      }
    },
    handlers,
    state,
    dispose: () => clearInterval(timer),
  };
}
