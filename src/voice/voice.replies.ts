import { readFileSync } from "node:fs";
import { writeSecretFile } from "../claude/connection.file.ts";
import { isDeliveredPrompt } from "../policy/policy.orders.detect.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "../telegram/telegram.label.ts";
import { turnReply } from "../telegram/telegram.relay.ts";
import { SAY } from "../speech/speech.listen.ts";
import { createChunker, type Chunker } from "./voice.chunks.ts";
import { NO_TELEGRAM_WHY, SPEAK_MAX_CHARS, type Explicit, type ReplyStream } from "./voice.explicit.ts";
import { plainLang } from "./voice.plain.ts";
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
  /** Host events: finished turns of a conversation with voice replies on are spoken. */
  onEvent(e: { type: string; managerId?: string; ev?: unknown; status?: unknown }): void;
  handlers: Handlers;
  state(): Promise<RepliesState>;
  dispose(): void;
}

interface Turn {
  scope: VoiceScope | null;
  owner: boolean;
  msgs: string[];
  spoke: boolean;
  /** The spoken stream of this turn, once its first text delta decided that it is read out; false = decided not to. */
  stream: { reply: ReplyStream; chunker: Chunker; msgId: string } | false | null;
  /** Text deltas arrived, so the turn is spoken as it streamed, not from the finished messages. */
  streamed: boolean;
}
const newTurn = (scope: VoiceScope | null, owner: boolean): Turn => ({ scope, owner, msgs: [], spoke: false, stream: null, streamed: false });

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
      stopStream(turns.get(id)); // voice replies off: what is still queued is not read out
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

  /** Whether this turn's reply is read out: his turn in a conversation that is on, or its own follow-up outside quiet hours. */
  function speaksTurn(managerId: string, t: Turn): boolean {
    const isOwnerTurn = t.owner && t.scope !== null && fresh(managerId) !== null;
    return isOwnerTurn ? modeIn(t.scope!, managerId) !== null : !d.quiet() && web.has(managerId);
  }
  function openStream(managerId: string, t: Turn, msgId: string) {
    const x = d.explicit();
    if (t.spoke || !x || !speaksTurn(managerId, t)) return void (t.stream = false);
    // ownerAt: his send time, for Response speed. A reply he did not ask for (a worker's report) that cuts an older one short says so first.
    const reply = x.openReply("web", managerId, { ownerAt: t.owner ? fresh(managerId)?.at : undefined, bridge: !t.owner });
    void reply.done.then(
      (r) => r.spoken || d.log(`voice replies: ${managerId} reply not spoken: ${r.why ?? "unknown"}`),
      (err) => d.log(`voice replies: ${managerId} reply failed: ${(err as Error).message}`),
    );
    t.stream = { reply, chunker: createChunker(), msgId };
  }
  const say = (t: Turn, chunks: string[]) => {
    if (t.stream) for (const c of chunks) t.stream.reply.say(c);
  };
  /** The turn is stale: chunks not spoken yet are dropped. */
  function stopStream(t: Turn | undefined) {
    if (t?.stream) t.stream.reply.cancel();
    if (t) t.stream = false;
  }
  /** A text delta of the live reply: the first one decides if the turn is read out; each is chunked and queued at once. */
  function onDelta(managerId: string, ev: { msgId?: unknown; text?: unknown }) {
    const msgId = typeof ev.msgId === "string" ? ev.msgId : "";
    if (!turns.has(managerId)) turns.set(managerId, newTurn(null, false)); // a turn it started by itself
    const t = turns.get(managerId)!;
    t.streamed = true;
    if (t.stream === null) openStream(managerId, t, msgId);
    if (!t.stream || t.spoke) return;
    if (t.stream.msgId !== msgId) {
      say(t, t.stream.chunker.flush()); // the next message of the turn (after a tool call): the last one is finished
      t.stream.msgId = msgId;
    }
    say(t, t.stream.chunker.push(ev.text as string));
  }
  function turnEnded(managerId: string, t: Turn | undefined, interrupted: boolean) {
    if (!t) return;
    if (interrupted || t.spoke) return stopStream(t);
    if (t.streamed) {
      if (!t.stream) return;
      say(t, t.stream.chunker.flush());
      return t.stream.reply.end();
    }
    // No deltas (a turn the host did not stream): the finished reply is chunked now.
    const text = turnReply(t.msgs).trim();
    if (!text) return;
    openStream(managerId, t, "");
    if (!t.stream) return;
    say(t, [...t.stream.chunker.push(text), ...t.stream.chunker.flush()]);
    t.stream.reply.end();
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
      if (turn) {
        turn.spoke = true; // this turn's reply is not spoken again
        stopStream(turn);
      }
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
        stopStream(turns.get(id));
        return void turns.delete(id);
      }
      if (e.type !== "ev" || !e.ev || typeof e.ev !== "object") return;
      const ev = e.ev as { type?: string; text?: unknown; kind?: unknown; msgId?: unknown; isError?: unknown; subtype?: unknown };
      if (ev.type === "user" && typeof ev.text === "string") {
        stopStream(turns.get(id)); // a new owner message: what is still queued from the last reply is stale
        const tg = ev.text.startsWith(TELEGRAM_LABEL);
        const fwd = ev.text.startsWith(FORWARDED_LABEL);
        turns.set(id, newTurn(tg || fwd ? "telegram" : "web", tg || (!fwd && !isDeliveredPrompt(ev.text))));
      } else if (ev.type === "delta" && ev.kind === "text" && typeof ev.text === "string") {
        onDelta(id, ev);
      } else if (ev.type === "message" && typeof ev.text === "string" && ev.text.trim()) {
        if (!turns.has(id)) turns.set(id, newTurn(null, false)); // a turn it started by itself
        const t = turns.get(id)!;
        t.msgs.push(ev.text.trim());
        if (t.stream && t.stream.msgId === (typeof ev.msgId === "string" ? ev.msgId : "")) say(t, t.stream.chunker.flush()); // the message is complete: speak its tail now
      } else if (ev.type === "turn_end") {
        const t = turns.get(id);
        turns.delete(id);
        sweep();
        turnEnded(id, t, ev.isError === true || ev.subtype === "interrupted");
      }
    },
    handlers,
    state,
    dispose: () => clearInterval(timer),
  };
}
