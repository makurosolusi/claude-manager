import type { SpeakAs } from "../speech/speech.speak.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import type { VoiceSettings } from "./voice.config.ts";
import type { ExplicitCore } from "./voice.explicit.ts";
import { BRIDGE, type ReplyFloor } from "./voice.floor.ts";
import { cleanForSpeech } from "./voice.speech.ts";
import type { TurnTiming } from "./voice.timing.ts";
import { TtsError } from "./voice.tts.ts";
import type { SpeakResult, VoiceRoute, VoiceScope } from "./voice.types.ts";

// One manager turn read out chunk by chunk while it is still written (docs/plans/streamed-voice-replies-t802.md). Split out of
// voice.explicit.ts, which lends it the engine (`ExplicitCore`), its readiness check and the host-wide floor (voice.floor.ts, T-841).
// A turn can last hours and hold many messages (T-2345): each is checked, capped and may fail on its own.

/** Most characters of one message that are read out (what is left stays text). */
export const REPLY_STREAM_MAX_CHARS = 1500;
/** Longest single spoken chunk of a reply. */
const REPLY_CHUNK_MAX_CHARS = 260;
/** Speech synthesis calls one reply turn keeps in flight; one until a message's first clip is ready (they share one processor, and the
 *  first words matter most), and one for the rest of the turn after a provider's 429. */
export const REPLY_PARALLEL = 2;
const UNREADABLE = "nothing in it can be read out";
const CUT_WHY = "it was stopped, or a newer reply took over";

type Where = Exclude<VoiceRoute, "text">;

/** A manager turn being read out chunk by chunk while the manager still writes it. */
export interface ReplyStream {
  /** Queues one chunk of the message being written (cleaned, masked, made ahead and spoken in order). Returns at once. */
  say(chunk: string): void;
  /** The message is complete; the next chunk begins a new one, with its own checks and cap. */
  next(): void;
  /** The turn is complete: after the last chunk the tabs get the closing `end` frame. */
  end(): void;
  /** The turn is stale (a new owner message, an interrupt, voice replies off): chunks not yet spoken are dropped, then the `end` frame goes out. */
  cancel(why?: string): void;
  /** Settles after `end` or `cancel` once the queue is done: whether anything was spoken, else why not. */
  done: Promise<SpeakResult>;
}

/** `ownerAt`: when the owner sent the message it answers, if known (for the timing). `bridge`: when this reply cuts an older one short,
 *  it leads with BRIDGE (not for an answer to the owner's own message: he knows a new reply is coming). `onSilent`: a message was not
 *  read at all, and why. */
export interface ReplyOptions { ownerAt?: number; bridge?: boolean; onSilent?: (why: string) => void }

export interface StreamDeps {
  c: ExplicitCore;
  /** Engine, place and cap checks (voice.explicit.ts). */
  ready: (scope: VoiceScope) => Promise<{ s: VoiceSettings; where: Where } | { why: string }>;
  /** Counts one message toward the host-wide hourly cap. */
  hit: () => void;
  floor: ReplyFloor;
  /** Runs `fn` after what was asked before it, by any turn: a later turn's words never overtake an earlier one's, nor its `end`. */
  line: (fn: () => void | Promise<void>) => void;
}

/** One turn id on the wire. A stream has one, and a new one only after the floor was taken from it: the tabs have retired the old id. */
interface Lane { turn: string; seq: number; where: Where; cfg: SpeakAs; follows: boolean; cut: boolean; last: Msg; timing: TurnTiming }
interface Ctx { cfg: SpeakAs; redact: (t: string) => string; lead: string; leadCfg: SpeakAs | null }
interface Msg {
  /** undefined = not opened yet; null = it cannot speak. */
  ctx?: Ctx | null;
  lane: Lane | null;
  /** Something was given to read. */
  said: boolean;
  /** Its first clip is made (or failed). */
  made: boolean;
  /** A chunk could not be made: the ones after it are not tried. */
  failed: boolean;
  /** Nothing more of it is spoken. */
  dead: boolean;
  /** The cap is reached: what is queued is spoken, nothing after it. */
  full: boolean;
  chars: number;
  spoken: boolean;
  why: string | null;
}
const newMsg = (): Msg => ({ lane: null, said: false, made: false, failed: false, dead: false, full: false, chars: 0, spoken: false, why: null });

export function openReplyStream(d: StreamDeps, scope: VoiceScope, managerId: string, o: ReplyOptions = {}): ReplyStream {
  const { c } = d;
  const openedAt = c.now();
  let msg = newMsg();
  let lane: Lane | null = null;
  let heard: Where | null = null; // where the first clip was spoken
  let why: string | null = null;
  let cancelled: string | null = null;
  let closed = false;
  const { promise: done, resolve: settle } = Promise.withResolvers<SpeakResult>();

  /** Nothing more of `m` is spoken. */
  const off = (m: Msg) => cancelled !== null || m.dead || m.lane?.cut === true;
  const fail = (m: Msg, err: unknown) => void ((m.dead = true), (m.why = err instanceof Error ? err.message.slice(0, 200) : "voice failed"));

  /** Chunks are synthesized ahead, in order and a few at a time, and delivered in order. */
  let slow = false;
  let active = 0;
  const waiting: { m: Msg; run: () => void }[] = [];
  const pump = () => {
    while (waiting.length && active < (slow || !waiting[0]!.m.made ? 1 : REPLY_PARALLEL)) waiting.shift()!.run();
  };
  /** The audio of one chunk, made when a slot is free; null when its message stopped before that. */
  function synthAhead(m: Msg, l: Lane, text: string, cfg: SpeakAs): Promise<Uint8Array | null> {
    const n = l.timing.chunks++;
    return new Promise((resolve, reject) => {
      const run = () => {
        if (off(m) || m.failed) return resolve(null);
        active++;
        const t0 = c.now();
        c.synth(cfg, text).then(
          (audio) => {
            l.timing.ttsMs[n] = c.now() - t0;
            if (n === 0) l.timing.firstClipReadyAt = c.now();
            resolve(audio);
          },
          (err: unknown) => {
            if (err instanceof TtsError && err.code === "rate") slow = true; // the provider is at its limit: one at a time for the rest of the turn
            m.failed = true;
            reject(err);
          },
        ).finally(() => ((active -= 1), (m.made = true), pump()));
      };
      waiting.push({ m, run });
      pump();
    });
  }
  const tag = (l: Lane) => ({ count: false, managerId, turn: l.turn, seq: l.seq, follows: l.follows });
  /** Delivers one chunk in the engine's queue, after its audio is made; skipped once its message stopped (it does not wait for the audio then). */
  async function deliverChunk(m: Msg, l: Lane, text: string, cfg: SpeakAs, audio: Promise<Uint8Array | null> | null): Promise<void> {
    if (!off(m)) await audio?.then(() => {}, () => {}); // a failure is reported by `guarded` below, with the engine's rules
    if (off(m)) return;
    const ok = await c.guarded(l.where, cfg, text, { ...tag(l), ...(audio ? { audio: audio as Promise<Uint8Array> } : {}) });
    if (!ok) return void ((m.why = c.problem().error ?? "it did not play"), (m.dead = true)); // a failed chunk stops the rest of its message
    l.seq++; // counted once it went out, so what was dropped leaves no gap a tab would wait for
    m.spoken = true;
    heard ??= l.where;
    if (l.where !== "browser") return;
    d.floor.sent(l.turn, text);
    l.timing.firstClipSentAt ??= c.now();
  }

  /** Settled at a message's first chunk, in order: readiness, its one cap hit, its language and voice, and the floor (another manager's
   *  reply still being read out stops here). */
  async function open(m: Msg, first: string): Promise<Ctx | null> {
    const r = await d.ready(scope);
    if ("why" in r) return (m.why = r.why), null;
    const secrets = await c.secrets().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
    if (off(m)) return null;
    d.hit();
    const redact = createRedactor(() => secrets);
    const cfg = { voice: r.s.voice, lang: c.textLang(r.s, redact(first)) };
    const begins = lane === null;
    const cutOther = d.floor.clear(managerId, begins && !o.bridge);
    if (!lane || lane.cut) {
      if (lane) leave(lane);
      const turn = crypto.randomUUID();
      const timing: TurnTiming = { turn, managerId, ownerAt: (begins && o.ownerAt) || null, firstDeltaAt: begins ? openedAt : c.now(), firstClipReadyAt: null, firstClipSentAt: null, chunks: 0, ttsMs: [] };
      lane = { turn, seq: 0, where: r.where, cfg, follows: d.floor.behind(managerId), cut: false, last: m, timing };
    }
    const l = lane;
    Object.assign(l, { where: r.where, cfg, last: m });
    m.lane = l;
    d.floor.take(l.turn, () => void (l.cut = true), managerId);
    const ours = c.langOf(r.s); // the bridge is in the owner's language (voice.lang, else ownerLanguage)
    const lead = cutOther && (o.bridge || !begins) ? `${BRIDGE[ours]} ` : "";
    // A reply in a language the bridge doesn't exist in: the bridge is spoken on its own, in its own language.
    const leadCfg = lead && cfg.lang !== "id" && cfg.lang !== "en" ? { voice: r.s.voice, lang: ours } : null;
    return { cfg, redact, lead, leadCfg };
  }
  /** Queues one clip of the turn. This Mac plays one sentence while it makes the next (voice.host.ts playSentences); a tab gets clips made ahead. */
  function queue(m: Msg, l: Lane, text: string, cfg: SpeakAs): void {
    const audio = l.where === "browser" ? synthAhead(m, l, text, cfg) : null;
    audio?.catch(() => {}); // reported where it is delivered
    void c.serial(() => deliverChunk(m, l, text, cfg, audio)).catch((err) => fail(m, err));
  }
  async function speakChunk(m: Msg, chunk: string): Promise<void> {
    if (off(m) || m.full || !cleanForSpeech(chunk, REPLY_CHUNK_MAX_CHARS)) return; // words that say nothing aloud cut nobody short
    if (m.ctx === undefined) m.ctx = await open(m, chunk);
    if (!m.ctx) return void (m.dead = true);
    let text = cleanForSpeech(m.ctx.redact(chunk), REPLY_CHUNK_MAX_CHARS);
    if (m.chars + text.length > REPLY_STREAM_MAX_CHARS) {
      m.full = true; // the cap: this chunk is cut, nothing after it is read
      text = cleanForSpeech(m.ctx.redact(chunk), Math.min(REPLY_CHUNK_MAX_CHARS, REPLY_STREAM_MAX_CHARS - m.chars));
    }
    if (!text) return;
    m.chars += text.length;
    const { lead, leadCfg } = m.ctx;
    m.ctx.lead = "";
    if (lead && leadCfg) queue(m, m.lane!, lead.trim(), leadCfg);
    else text = lead + text; // the bridge rides in the first chunk's own speech request
    queue(m, m.lane!, text, m.ctx.cfg);
  }

  /** The turn id is not used any more. */
  function leave(l: Lane): void {
    d.floor.done(l.turn);
    if (l.where === "browser" && l.timing.chunks) c.timings.add(l.timing);
  }
  /** After the last chunk of `m`: a message nobody heard is told, and between two messages the floor is free. */
  function finish(m: Msg): void {
    d.line(() => void c.serial(async () => {
      if (!m.spoken) {
        why = m.why ?? cancelled ?? (m.lane?.cut ? CUT_WHY : UNREADABLE);
        o.onSilent?.(why);
      }
      if (m.lane?.last === m) d.floor.rest(m.lane.turn);
    }));
  }
  function close(): void {
    if (closed) return;
    closed = true;
    if (msg.said) finish(msg);
    d.line(() => void c.serial(async () => {
      if (lane && !lane.cut) await c.guarded(lane.where, lane.cfg, "", { ...tag(lane), end: true }); // the tab stops waiting for more; no audio, browser route only
      if (lane) leave(lane);
    }).catch((err: unknown) => void (why = err instanceof Error ? err.message : "voice failed"))
      .then(() => settle(heard ? { spoken: true, where: heard } : { spoken: false, where: null, why: why ?? UNREADABLE })));
  }
  return {
    say(chunk) {
      const m = msg;
      m.said = true;
      d.line(() => speakChunk(m, chunk).catch((err) => fail(m, err)));
    },
    next() {
      finish(msg);
      msg = newMsg();
    },
    end: close,
    cancel: (reason = "it was cancelled") => ((cancelled ??= reason), close()),
    done,
  };
}
