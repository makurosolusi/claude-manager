import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { SAY } from "../speech/speech.listen.ts";
import { createChunker } from "./voice.chunks.ts";
import { NO_TELEGRAM_WHY, SPEAK_MAX_CHARS, type Explicit, type ReplyOptions, type ReplyStream } from "./voice.explicit.ts";
import { plainLang } from "./voice.plain.ts";
import { savedModes, saveModes } from "./voice.replies.file.ts";
import { TurnReader } from "./voice.turn.reader.ts";
import type { RepliesState, ReplyMode, SamplesResult, SpeakResult, VoiceLang, VoiceModeEvent, VoiceScope } from "./voice.types.ts";
import type { VoiceVerbs } from "./voice.verbs.types.ts";
import { voiceSwitch } from "./voice.words.ts";

// Voice replies: the owner asks a manager to answer aloud ("bacakan", "voice mode") and to stop ("pakai teks"). Kept per
// manager's dashboard chat, saved to disk, switched off after a quiet stretch. The Telegram chat has no such mode: its voice notes
// answer his own voice note, a Listen press or `speak` (telegram.voice.send.ts).
// Every request a manager makes works only while the owner wrote to it in the last FRESH_MS.
// What is being read stops only for the owner: his new message, Stop, Read aloud, voice replies off, his interrupt, the manager's exit (T-2345).

export { anyRepliesOn } from "./voice.replies.file.ts";

/** The owner wrote to that manager this recently: speech on request may run. */
export const FRESH_MS = 15 * 60_000;
/** Voice replies switch off after this long with no owner message in that conversation. */
export const REPLIES_IDLE_MS = 6 * 3_600_000;
/** After a called message the manager is read aloud this long, unless he writes to it. */
export const CALLED_MS = 30 * 60_000;
/** `speak`: one per manager per this long. */
export const SPEAK_GAP_MS = 5000;
/** `voice.quick`: his own message within this long of the sentence does not cut it. */
export const QUICK_FRESH_MS = 15_000;
export const QUICK_MAX_CHARS = 400;
const SWEEP_MS = 60_000;
const NEW_MESSAGE = "he wrote a new message";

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

type Handlers = { [K in "voice.speak" | "voice.quick" | "voice.read" | "voice.replies" | "voice.samples" | "voice.use"]: (a: VoiceVerbs[K]["args"]) => Promise<VoiceVerbs[K]["result"]> };
export interface VoiceReplies {
  /**
   * The owner's own message to `managerId` (never agent, peer or forwarded text): opens the window and may flip the mode.
   * `dictated`: he spoke it into the chat mic; that alone changes nothing, only his switch words turn spoken replies on or off.
   * `aloud`: he called the manager; it is read aloud until he writes again (CALLED_MS at most), the speaker button unchanged.
   * `line` = what to tell him.
   */
  ownerText(managerId: string, text: string, scope: VoiceScope, dictated?: boolean, aloud?: boolean): { flip: "on" | "off" | null; line: string | null };
  /** Host events: every message of a conversation with voice replies on is spoken, as it is written. */
  onEvent(e: { type: string; managerId?: string; ev?: unknown; status?: unknown; manager?: unknown }): void;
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
}
type Cut = { by?: unknown } | null | undefined;
/** The owner himself ended a manager's work, by the exit its record names. */
function ownerEnded(manager: unknown): boolean {
  const exit = (manager as { exit?: { reason?: unknown; cut?: Cut } | null } | null | undefined)?.exit;
  return exit?.reason === "owner" || exit?.cut?.by === "owner";
}

export function createVoiceReplies(d: RepliesDeps): VoiceReplies {
  const now = d.now ?? Date.now;
  const web = new Map<string, ReplyMode>();
  /**
   * When he last called each manager; gone with his next message or a hard off. Never saved, never shown on the button. Kept also while the
   * speaker is on: the ear may move on before the manager starts on his call, and its answer is still wanted (T-2789).
   */
  const called = new Map<string, number>();
  /** Switched off softly while a turn ran: that turn is still read to its end, then the manager is silent. */
  const lasting = new Set<string>();
  /** Its answers are read aloud: the speaker button is on, he called it, or its last turn is still being read. */
  const heard = (id: string) => web.has(id) || lasting.has(id) || now() - (called.get(id) ?? -Infinity) < CALLED_MS;
  /** When and where the owner last wrote to each manager. */
  const owner = new Map<string, { at: number; scope: VoiceScope }>();
  const turns = new Map<string, Turn>();
  /** Which words of each manager are read, each once, also over the end of a turn. */
  const readers = new Map<string, TurnReader>();
  /** The engine that read last: during a recording there is none to speak, and it must still stop. */
  let speaker: Explicit | undefined;
  /** The replies of each manager still being made or sent, also of turns that are over. */
  const reading = new Map<string, Set<ReplyStream>>();
  const lastSpeak = new Map<string, number>();
  /** Each manager's last quick sentence while no full stop came after it; `met`: his message with its words has arrived. */
  const quick = new Map<string, { reply: ReplyStream; at: number; met: boolean }>();
  /** The managers that said something aloud since his last message. */
  const began = new Set<string>();
  let ready = { ready: false, why: SAY.cantHere as string | null };

  try {
    for (const [id, m] of savedModes(d.file)) if (d.known(id)) web.set(id, m);
  } catch (err) {
    d.log(`voice replies: all off: ${(err as Error).message}`);
  }

  const save = () => {
    try {
      saveModes(d.file, web);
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

  function set(id: string, on: boolean, by: ReplyMode["by"], { reason, soft }: { reason?: "idle"; soft?: boolean } = {}) {
    lasting.delete(id);
    if (on) {
      web.set(id, { on: true, at: now(), by });
      readers.get(id)?.take();
    } else {
      if (!soft) hush(id, "voice replies were turned off");
      else if (turns.has(id)) lasting.add(id);
      web.delete(id);
      if (!soft) called.delete(id);
    }
    save();
    d.emit({ type: "voiceMode", id: crypto.randomUUID(), managerId: id, scope: "web", on, ready: ready.ready, at: now(), ...(reason ? { reason } : {}) });
  }
  function sweep() {
    const t = now();
    for (const [id, m] of web) if (t - m.at >= REPLIES_IDLE_MS) set(id, false, m.by, { reason: "idle" });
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
  /** One line for what is not read although voice replies are on; never its words. */
  const logUnread = (managerId: string, chars: number, why: string) => {
    if (heard(managerId)) d.log(`voice replies: ${managerId} ${chars} characters not read aloud: ${why}`);
  };
  function openReply(managerId: string, o: ReplyOptions): ReplyStream {
    speaker = d.explicit()!;
    const reply = speaker.openReply("web", managerId, { ...o, onUnread: (chars, why) => logUnread(managerId, chars, why) });
    const open = reading.get(managerId) ?? new Set();
    reading.set(managerId, open.add(reply));
    void reply.done.then(() => {
      open.delete(reply);
      if (!open.size && reading.get(managerId) === open) reading.delete(managerId);
    });
    return reply;
  }
  function newReader(managerId: string): TurnReader {
    let silent: string | null = null; // why the message that began last is not read; null = voice replies were off
    const reader = new TurnReader({
      begin() {
        silent = null;
        if (!heard(managerId)) return false;
        const t = turnOf(managerId);
        silent = silentWhy(managerId, t);
        if (silent !== null) return false;
        // ownerAt: his send time, for Response speed. A reply he did not ask for (a worker's report) that cuts an older one short says so first.
        t.reply ??= openReply(managerId, { ownerAt: t.owner ? fresh(managerId)?.at : undefined, bridge: !t.owner });
        began.add(managerId);
        speaker?.prepare();
        return true;
      },
      say: (chunk, msgId) => turns.get(managerId)?.reply?.say(chunk, msgId),
      next: (chars) => turns.get(managerId)?.reply?.next(chars),
      skip: (chars) => void (silent !== null && logUnread(managerId, chars, silent)),
    });
    readers.set(managerId, reader);
    return reader;
  }
  function newTurn(managerId: string, from: VoiceScope | null): Turn {
    const t: Turn = { owner: from, spoke: false, reply: null };
    turns.set(managerId, t);
    return t;
  }
  const turnOf = (managerId: string) => turns.get(managerId) ?? newTurn(managerId, null); // none yet: a turn it started by itself
  const readerOf = (managerId: string) => (turnOf(managerId), readers.get(managerId) ?? newReader(managerId));
  /** Everything of this manager still being read stops, also what a tab has and did not play yet. */
  function hush(managerId: string, why: string) {
    quick.delete(managerId);
    (d.explicit() ?? speaker)?.stopReply(why, managerId);
    drop(managerId, why);
  }
  /** Nothing more of the replies is made, except of `keep`; what the tabs already have is left to play. */
  function drop(managerId: string, why: string, keep?: ReplyStream) {
    const open = reading.get(managerId);
    for (const reply of open ?? []) {
      if (reply === keep) continue;
      reply.cancel(why);
      open!.delete(reply); // not read any more, also while its last audio is still being made
    }
    if (open && !open.size) reading.delete(managerId);
    const t = turns.get(managerId);
    if (t) t.reply = null;
    readers.get(managerId)?.mute();
  }
  const freshQuick = (managerId: string) => {
    const q = quick.get(managerId);
    return q && now() - q.at < QUICK_FRESH_MS ? q : null;
  };
  /** The turn is over; what was written is still read. */
  function endTurn(managerId: string) {
    readers.get(managerId)?.end();
    turns.get(managerId)?.reply?.end();
    turns.delete(managerId);
    lasting.delete(managerId);
  }
  /** Loads what a reply needs before the manager writes one. */
  const prepare = (managerId: string) => void (heard(managerId) && d.explicit()?.prepare());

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
      began.add(a.managerId);
      if (turn) turn.spoke = true; // this turn's next messages are not spoken again; what is being read goes on
      return x.speak(text, o.scope, { managerId: a.managerId });
    },
    "voice.quick": async (a): Promise<SpeakResult> => {
      const no = (why: string): SpeakResult => ({ spoken: false, where: null, why });
      const id = a?.managerId;
      const ifSilent = a?.ifSilent === true;
      if (!id || !(ifSilent ? heard(id) : web.has(id))) return no("voice replies are off for this manager");
      if (!d.explicit()) return no("the voice is not running");
      const text = typeof a.text === "string" ? a.text.trim().slice(0, QUICK_MAX_CHARS) : "";
      if (!text) return no("give the text to speak");
      if (ifSilent && (reading.has(id) || began.has(id))) return no("the manager is being read, or its answer was");
      if (!ifSilent) hush(id, "a quick sentence took over");
      const reply = openReply(id, { ownerAt: Number.isFinite(a.ownerAt) ? a.ownerAt : undefined, quick: true });
      quick.set(id, { reply, at: now(), met: ifSilent }); // said after his message came: his next one stops it
      const chunker = createChunker();
      for (const chunk of [...chunker.push(text), ...chunker.flush()]) reply.say(chunk);
      reply.end();
      return reply.done;
    },
    // His own press in his page: no recent message needed, and voice replies and quiet hours are not asked.
    "voice.read": async (a): Promise<SpeakResult> => {
      const no = (why: string): SpeakResult => ({ spoken: false, where: null, why });
      const id = a?.managerId;
      const parts = (Array.isArray(a?.parts) ? a.parts : []).filter((p) => typeof p?.id === "string" && typeof p.text === "string" && p.text.trim());
      if (!id || !parts.length) return no("give the text to read");
      if (!(await refreshReady()).ready) return no(SAY.cantHere);
      const place = await d.explicit()?.place();
      if (!place || !d.explicit()) return no("the voice is not running, or a conversation is being recorded"); // a recording may have begun meanwhile
      if ("why" in place) return no(place.why);
      // He hears one answer at a time: every manager's reading stops, also one a page holds paused.
      const why = "he asked to hear another answer";
      quick.clear();
      (d.explicit() ?? speaker)?.stopReply(why);
      for (const other of new Set([...reading.keys(), id])) drop(other, why);
      const reply = openReply(id, { asked: true });
      for (const part of parts) {
        const chunker = createChunker();
        for (const chunk of [...chunker.push(part.text), ...chunker.flush()]) reply.say(chunk, part.id);
        reply.next(part.text.length);
      }
      reply.end();
      return { spoken: true, where: place.where }; // not `reply.done`: a long answer takes minutes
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
      const soft = !a.on && a.soft === true;
      if (a.on || web.has(id) || (!soft && (lasting.has(id) || called.has(id)))) set(id, a.on, a.by === "owner" ? "owner" : "manager", { soft });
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
    ownerText(managerId, text, scope, _dictated, aloud) {
      owner.set(managerId, { at: now(), scope });
      lasting.delete(managerId);
      began.delete(managerId);
      if (aloud && scope === "web") called.set(managerId, now());
      else called.delete(managerId);
      const q = freshQuick(managerId);
      if (q && !q.met) {
        q.met = true; // the message the quick sentence already speaks of
        drop(managerId, NEW_MESSAGE, q.reply);
      } else hush(managerId, NEW_MESSAGE);
      if (scope === "telegram") return { flip: null, line: null }; // no replies mode there: his words switch nothing
      const current = modeIn(scope, managerId);
      if (current) current.at = now(); // he is still here: the idle switch-off counts from now
      void refreshReady();
      const flip = voiceSwitch(text);
      if (!flip) {
        if (current) save();
        prepare(managerId);
        return { flip, line: null };
      }
      const L = LINES[plainLang(text)];
      if (flip === "off") {
        called.delete(managerId);
        if (current) set(managerId, false, "owner");
        return { flip, line: L.off };
      }
      set(managerId, true, "owner");
      prepare(managerId);
      return { flip, line: ready.ready ? L.on : L.onCant };
    },
    onEvent(e) {
      const id = e.managerId;
      if (!id) return;
      if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) {
        // Suspended by the host (an idle chat, a restart, a crash) is not the owner's doing: what it wrote is still read.
        if (e.status === "exited" || ownerEnded(e.manager)) hush(id, "the manager was stopped");
        endTurn(id);
        if (e.status === "exited") readers.delete(id);
        return;
      }
      if (e.type !== "ev" || !e.ev || typeof e.ev !== "object") return;
      const ev = e.ev as { type?: string; text?: unknown; kind?: unknown; msgId?: unknown; cut?: Cut };
      const msgId = typeof ev.msgId === "string" ? ev.msgId : "";
      if (ev.type === "user" && typeof ev.text === "string") {
        const tg = ev.text.startsWith(TELEGRAM_LABEL);
        if (!tg && (ev.text.startsWith(FORWARDED_LABEL) || isDeliveredPrompt(ev.text))) {
          // A worker's report, an app note or another manager's message stops nothing; read in the middle of a turn, it belongs to it.
          turnOf(id);
          return prepare(id);
        }
        const q = freshQuick(id);
        if (q) drop(id, NEW_MESSAGE, q.reply);
        else hush(id, NEW_MESSAGE); // what it wrote between his sending and now is stale too
        lasting.delete(id);
        began.delete(id);
        newTurn(id, tg ? "telegram" : "web");
      } else if (ev.type === "delta" && ev.kind === "text" && typeof ev.text === "string") {
        readerOf(id).delta(msgId, ev.text);
      } else if (ev.type === "message" && typeof ev.text === "string" && ev.text.trim()) {
        readerOf(id).message(msgId, ev.text);
      } else if (ev.type === "turn_end") {
        if (ev.cut?.by === "owner") hush(id, "he interrupted the manager"); // any other end, also a failed one: what was written is read
        endTurn(id);
        sweep();
      }
    },
    handlers,
    state,
    dispose: () => clearInterval(timer),
  };
}
