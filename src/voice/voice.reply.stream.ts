import type { SpeakAs } from "../speech/speech.speak.ts";
import { createRedactor } from "../telegram/telegram.redact.ts";
import type { VoiceSettings } from "./voice.config.ts";
import type { ExplicitCore } from "./voice.explicit.ts";
import { BACKLOG_MS, BRIDGE, type ReplyFloor } from "./voice.floor.ts";
import { cleanForSpeech } from "./voice.speech.ts";
import type { TurnTiming } from "./voice.timing.ts";
import { TtsError } from "./voice.tts.ts";
import type { SpeakResult, VoiceRoute, VoiceScope } from "./voice.types.ts";

// One manager turn read out chunk by chunk while it is still written (docs/plans/streamed-voice-replies-t802.md). Split out of
// voice.explicit.ts, which lends it the engine (`ExplicitCore`), its readiness check and the host-wide floor (voice.floor.ts, T-841).
// A turn can last hours and hold many messages (T-2345): each is checked on its own, may fail on its own and is read to its end.

/** A technical limit, not a style: most characters of one message that are read out (what is left stays text). */
export const REPLY_STREAM_MAX_CHARS = 20_000;
/** With BACKLOG_MS of speech ahead, a message shorter than this is left out, unless it is the last one of its turn. */
export const SHORT_CHARS = 200;
/** Longest single spoken chunk of a reply. */
const REPLY_CHUNK_MAX_CHARS = 260;
/** Speech synthesis calls one reply turn keeps in flight; one until a message's first clip is ready (they share one processor, and the
 *  first words matter most), and one for the rest of the turn after a provider's 429. */
export const REPLY_PARALLEL = 2;
const UNREADABLE = "nothing in it can be read out";
const LONG_WHY = `it is longer than ${REPLY_STREAM_MAX_CHARS} characters`;
const SKIP_WHY = "a short message in the middle of the work, with minutes of speech still ahead";

type Where = Exclude<VoiceRoute, "text">;

/** A manager turn being read out chunk by chunk while the manager still writes it. */
export interface ReplyStream {
  /** Queues one chunk of the message being written (cleaned, masked, made ahead and spoken in order). Returns at once. `msgId`: the chat
   *  message it is from, sent with its clips. */
  say(chunk: string, msgId?: string): void;
  /** The message is complete (`chars` long); the next chunk begins a new one, with its own checks. */
  next(chars?: number): void;
  /** The turn is complete: after the last chunk the tabs get the closing `end` frame. */
  end(): void;
  /** The turn is stale (a new owner message, voice replies off): chunks not yet spoken are dropped, then the `end` frame goes out. */
  cancel(why?: string): void;
  /** Settles after `end` or `cancel` once the queue is done: whether anything was spoken, else why not. */
  done: Promise<SpeakResult>;
}

/** `ownerAt`: when the owner sent the message it answers, if known (for the timing). `bridge`: when this reply cuts an older one short,
 *  it leads with BRIDGE (not for an answer to the owner's own message: he knows a new reply is coming). `onUnread`: this many characters
 *  were not read, and why; once for each message, or for the whole turn when it was stopped. `quick`: marks every frame of the stream.
 *  `all`: he asked to hear it, so no short message is left out for the speech still ahead. */
export interface ReplyOptions { ownerAt?: number; bridge?: boolean; quick?: true; all?: true; onUnread?: (chars: number, why: string) => void }

export interface StreamDeps {
  c: ExplicitCore;
  /** Engine, place and cap checks (voice.explicit.ts). */
  ready: (scope: VoiceScope) => Promise<{ s: VoiceSettings; where: Where } | { why: string }>;
  /** Counts one message toward the host-wide hourly cap. */
  hit: () => void;
  floor: ReplyFloor;
  /** Runs `fn` after what this manager's turns asked before it: a later turn's words never overtake an earlier one's, nor its `end`. */
  line: (fn: () => void | Promise<void>) => void;
}

/** One turn id on the wire. A stream has one, and a new one only after the floor was taken from it: the tabs have retired the old id. */
interface Lane { turn: string; seq: number; where: Where; cfg: SpeakAs; follows: boolean; cut: boolean; last: Msg; timing: TurnTiming }
/** `ours`: the bridge's language. `before`: that of the message's last chunk. */
interface Ctx { s: VoiceSettings; redact: (t: string) => string; lead: string; ours: string; before?: string }
/** One piece as it was given, and the chat message it is from. */
interface Chunk { text: string; msgId?: string }
interface Msg {
  /** undefined = not opened yet; null = it cannot speak. */
  ctx?: Ctx | null;
  lane: Lane | null;
  /** Its chunks while it is not sure that it is read (SHORT_CHARS); null = it is. */
  hold?: Chunk[] | null;
  /** No more chunks of it come. */
  whole: boolean;
  /** Its first clip is made (or failed). */
  made: boolean;
  /** A chunk could not be made: the ones after it are not tried. */
  failed: boolean;
  /** Nothing more of it is spoken. */
  dead: boolean;
  /** REPLY_STREAM_MAX_CHARS is reached: what is queued is spoken, nothing after it. */
  full: boolean;
  chars: number;
  /** Characters it was given, and those spoken or with nothing to say aloud. */
  given: number;
  used: number;
  spoken: boolean;
  /** What of it was not read is told. */
  told: boolean;
  why: string | null;
}
const newMsg = (): Msg => ({ lane: null, whole: false, made: false, failed: false, dead: false, full: false, chars: 0, given: 0, used: 0, spoken: false, told: false, why: null });

export function openReplyStream(d: StreamDeps, scope: VoiceScope, managerId: string, o: ReplyOptions = {}): ReplyStream {
  const { c } = d;
  const openedAt = c.now();
  let msg = newMsg();
  /** Messages begun and not finished. */
  const live = new Set<Msg>();
  /** The short message that waits for what comes after it. */
  let parked: Msg | null = null;
  let lane: Lane | null = null;
  /** Settles once the message before is made and sent. */
  let before: Promise<void> = Promise.resolve();
  let heard: Where | null = null; // where the first clip was spoken
  let why: string | null = null;
  let closed = false;
  const { promise: done, resolve: settle } = Promise.withResolvers<SpeakResult>();

  /** Nothing more of `m` is spoken. */
  const off = (m: Msg) => m.dead || m.lane?.cut === true;
  const fail = (m: Msg, err: unknown) => void ((m.dead = true), (m.why = err instanceof Error ? err.message.slice(0, 200) : "voice failed"));
  /** All of the turn that was given so far stops (or only what speaks as `only`), with `unheard` characters still in the tab. */
  function drop(reason: string, unheard = 0, only?: Lane): void {
    let chars = unheard;
    for (const m of live) {
      if (only && m.lane !== only) continue;
      if (!m.told) chars += m.given - m.used;
      Object.assign(m, { dead: true, told: true, why: m.why ?? reason });
    }
    if (chars > 0) o.onUnread?.(chars, reason);
  }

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
  const tag = (l: Lane) => ({ count: false, managerId, turn: l.turn, seq: l.seq, follows: l.follows, quick: o.quick });
  /** Delivers one chunk in the engine's queue, after its audio is made; skipped once its message stopped (it does not wait for the audio then). */
  async function deliverChunk(m: Msg, l: Lane, text: string, cfg: SpeakAs, audio: Promise<Uint8Array | null> | null, given: number, msgId?: string): Promise<void> {
    if (!off(m)) await audio?.then(() => {}, () => {}); // a failure is reported by `guarded` below, with the engine's rules
    if (off(m)) return;
    const ok = await c.guarded(l.where, cfg, text, { ...tag(l), msgId, ...(audio ? { audio: audio as Promise<Uint8Array> } : {}) });
    if (!ok) return void ((m.why = c.problem().error ?? "it did not play"), (m.dead = true)); // a failed chunk stops the rest of its message
    l.seq++; // counted once it went out, so what was dropped leaves no gap a tab would wait for
    m.spoken = true;
    m.used += given;
    heard ??= l.where;
    if (l.where !== "browser") return;
    d.floor.sent(l.turn, text.length);
    l.timing.firstClipSentAt ??= c.now();
  }

  /** Settled at a message's first chunk, in order: readiness, its one cap hit, its voice, and the floor (voice.floor.ts). */
  async function open(m: Msg, first: string): Promise<Ctx | null> {
    await before; // the floor is asked for again between two messages, so another manager that waits gets its turn there
    const r = await d.ready(scope);
    if ("why" in r) return (m.why = r.why), null;
    const secrets = await c.secrets().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
    const redact = createRedactor(() => secrets);
    const cfg = { voice: r.s.voice, lang: c.textLang(r.s, redact(first)) };
    let ctx: Ctx | null = null;
    await d.floor.enter({ managerId, gone: () => off(m), stop: (reason) => drop(reason), over: () => closed }, ({ cut, follows }) => {
      d.hit();
      const begins = lane === null;
      if (!lane || lane.cut) {
        if (lane) leave(lane);
        const turn = crypto.randomUUID();
        const timing: TurnTiming = { turn, managerId, ownerAt: (begins && o.ownerAt) || null, firstDeltaAt: begins ? openedAt : c.now(), firstClipReadyAt: null, firstClipSentAt: null, chunks: 0, ttsMs: [] };
        lane = { turn, seq: 0, where: r.where, cfg, follows, cut: false, last: m, timing };
      }
      const l = lane;
      Object.assign(l, { where: r.where, cfg, last: m });
      m.lane = l;
      d.floor.take(l.turn, (reason, unheard, all) => ((l.cut = true), drop(reason, unheard, all ? undefined : l)), managerId, () => closed);
      const ours = c.langOf(r.s); // the bridge is in the owner's language (voice.lang, else ownerLanguage)
      const lead = cut && (o.bridge || !begins) ? `${BRIDGE[ours]} ` : "";
      ctx = { s: r.s, redact, lead, ours };
    });
    return ctx;
  }
  /** Queues one clip of the turn. This Mac plays one sentence while it makes the next (voice.host.ts playSentences); a tab gets clips made ahead. */
  function queue(m: Msg, l: Lane, text: string, cfg: SpeakAs, given: number, msgId?: string): void {
    const audio = l.where === "browser" ? synthAhead(m, l, text, cfg) : null;
    audio?.catch(() => {}); // reported where it is delivered
    d.floor.queued(l.turn, text.length);
    void c.serial(() => deliverChunk(m, l, text, cfg, audio, given, msgId)).catch((err) => fail(m, err)).then(() => d.floor.queued(l.turn, -text.length));
  }
  async function speakChunk(m: Msg, { text: chunk, msgId }: Chunk): Promise<void> {
    if (off(m) || m.full) return;
    if (!cleanForSpeech(chunk, REPLY_CHUNK_MAX_CHARS)) return void (m.used += chunk.length); // words that say nothing aloud cut nobody short
    if (m.ctx === undefined) m.ctx = await open(m, chunk);
    if (!m.ctx) return void (m.dead = true);
    let text = cleanForSpeech(m.ctx.redact(chunk), REPLY_CHUNK_MAX_CHARS);
    if (m.chars + text.length > REPLY_STREAM_MAX_CHARS) {
      m.full = true; // this chunk is cut, nothing after it is read
      m.why = LONG_WHY;
      text = cleanForSpeech(m.ctx.redact(chunk), Math.min(REPLY_CHUNK_MAX_CHARS, REPLY_STREAM_MAX_CHARS - m.chars));
    }
    if (!text) return;
    m.chars += text.length;
    const { s, lead, ours, before } = m.ctx;
    const cfg = { voice: s.voice, lang: c.textLang(s, m.ctx.redact(chunk), before) };
    Object.assign(m.ctx, { lead: "", before: cfg.lang });
    // A chunk in another language than the bridge: the bridge is spoken on its own, in its own language.
    if (lead && cfg.lang !== ours) queue(m, m.lane!, lead.trim(), { voice: s.voice, lang: ours }, 0, msgId);
    else text = lead + text; // the bridge rides in the first chunk's own speech request
    queue(m, m.lane!, text, cfg, chunk.length, msgId);
  }

  const crowded = () => !o.all && d.floor.ahead(managerId) > BACKLOG_MS;
  /** One chunk, in the manager's line. With much speech ahead a message is held until it is long enough, or known to be its turn's last. */
  async function take(m: Msg, chunk: Chunk): Promise<void> {
    if (parked && parked !== m) await unpark(false);
    if (m.hold === undefined) m.hold = crowded() ? [] : null;
    if (!m.hold) return speakChunk(m, chunk);
    m.hold.push(chunk);
    parked = m;
    if (m.given >= SHORT_CHARS) await release(m);
  }
  async function release(m: Msg): Promise<void> {
    const chunks = m.hold ?? [];
    m.hold = null;
    parked = null;
    for (const chunk of chunks) await speakChunk(m, chunk);
  }
  /** What comes after the held message is known: it is read, or left out when it is not the turn's last and much is still ahead. */
  async function unpark(last: boolean): Promise<void> {
    const m = parked!;
    if (!last && crowded()) [m.dead, m.why, m.hold, parked] = [true, SKIP_WHY, null, null];
    else await release(m).catch((err) => fail(m, err));
    if (m.whole) finish(m);
  }

  /** The turn id is not used any more. */
  function leave(l: Lane): void {
    d.floor.rest(l.turn, true);
    if (l.where === "browser" && l.timing.chunks) c.timings.add(l.timing);
  }
  /** After the last chunk of `m`: what was not read is told, and between two messages the floor is free. */
  function finish(m: Msg): void {
    before = c.serial(async () => {
      live.delete(m);
      if (!m.spoken) why = m.why ?? UNREADABLE;
      if (!m.told && (!m.spoken || m.given > m.used)) o.onUnread?.(m.given - m.used || m.given, m.why ?? UNREADABLE);
      if (m.lane?.last === m) d.floor.rest(m.lane.turn);
    });
  }
  function complete(chars = 0): void {
    const m = msg;
    msg = newMsg();
    if (!m.given) Object.assign(m, { given: chars, used: chars });
    d.line(() => {
      m.whole = true;
      if (!m.hold) finish(m);
    });
  }
  function close(): void {
    if (closed) return;
    closed = true;
    if (msg.given) complete();
    d.line(async () => {
      if (parked) await unpark(true);
      await c.serial(async () => {
        if (lane && !lane.cut) await c.guarded(lane.where, lane.cfg, "", { ...tag(lane), end: true }); // the tab stops waiting for more; no audio, browser route only
        if (lane) leave(lane);
      }).catch((err: unknown) => void (why = err instanceof Error ? err.message : "voice failed"));
      settle(heard ? { spoken: true, where: heard } : { spoken: false, where: null, why: why ?? UNREADABLE });
    });
  }
  return {
    say(chunk, msgId) {
      const m = msg;
      m.given += chunk.length;
      live.add(m);
      d.line(() => take(m, { text: chunk, msgId }).catch((err) => fail(m, err)));
    },
    next: complete,
    end: close,
    cancel: (reason = "it was cancelled") => (drop(reason), close()),
    done,
  };
}
