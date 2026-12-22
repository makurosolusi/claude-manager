import { createRedactor } from "../telegram/telegram.redact.ts";
import type { VoiceSettings } from "./voice.config.ts";
import type { ExplicitCore } from "./voice.explicit.ts";
import { BRIDGE, type ReplyFloor } from "./voice.floor.ts";
import { plainLang } from "./voice.plain.ts";
import { cleanForSpeech } from "./voice.speech.ts";
import type { TurnTiming } from "./voice.timing.ts";
import { TtsError, type TtsConfig } from "./voice.tts.ts";
import type { SpeakResult, VoiceRoute, VoiceScope } from "./voice.types.ts";

// One spoken reply read out chunk by chunk while the manager still writes it (docs/plans/streamed-voice-replies-t802.md). Split out of
// voice.explicit.ts, which lends it the engine (`ExplicitCore`), its readiness check and the host-wide floor (voice.floor.ts, T-841).

/** Most characters of one reply turn that are read out (what is left stays text). */
export const REPLY_STREAM_MAX_CHARS = 1500;
/** Longest single spoken chunk of a reply. */
const REPLY_CHUNK_MAX_CHARS = 260;
/** Speech synthesis calls one reply turn keeps in flight; a provider's 429 drops the turn to one. */
export const REPLY_PARALLEL = 3;

type Where = Exclude<VoiceRoute, "text">;

/** A reply being read out chunk by chunk while the manager still writes it. */
export interface ReplyStream {
  /** Queues one chunk of the written reply (cleaned, masked, made up to REPLY_PARALLEL at a time and spoken in order). Returns at once. */
  say(chunk: string): void;
  /** The reply is complete: after the last chunk the tabs get the closing `end` frame. */
  end(): void;
  /** The reply is stale (a new owner message, an interrupt, voice replies off): chunks not yet spoken are dropped, then the `end` frame goes out. */
  cancel(): void;
  /** Settles after `end` or `cancel` once the queue is done: whether anything was spoken, else why not. */
  done: Promise<SpeakResult>;
}

/** `ownerAt`: when the owner sent the message it answers, if known (for the timing). `bridge`: when this reply cuts an older one short,
 *  it leads with BRIDGE (not for an answer to the owner's own message: he knows a new reply is coming). */
export interface ReplyOptions { ownerAt?: number; bridge?: boolean }

export interface StreamDeps {
  c: ExplicitCore;
  /** Token, place and cap checks (voice.explicit.ts). */
  ready: (scope: VoiceScope) => Promise<{ s: VoiceSettings; token: string; where: Where } | { why: string }>;
  /** Counts the turn once toward the host-wide hourly cap. */
  hit: () => void;
  floor: ReplyFloor;
}

export function openReplyStream(d: StreamDeps, scope: VoiceScope, managerId: string, o: ReplyOptions = {}): ReplyStream {
  const { c } = d;
  const no = (why: string): SpeakResult => ({ spoken: false, where: null, why });
  const turn = crypto.randomUUID();
  type Ctx = { where: Where; cfg: TtsConfig; redact: (t: string) => string; lead: string; leadCfg: TtsConfig | null };
  let ctx: Ctx | null | undefined; // undefined = not opened yet; null = it cannot speak
  let dead = false;
  let cut = false; // a newer reply took the floor: its clips retire this turn in the tab, so no `end` frame goes out for it
  let why: string | null = null;
  let seq = 0;
  let chars = 0;
  let spoken = false;
  let closed = false;
  const tag = { count: false, managerId, turn };
  const timing: TurnTiming = { turn, managerId, ownerAt: o.ownerAt ?? null, firstDeltaAt: c.now(), firstClipReadyAt: null, firstClipSentAt: null, chunks: 0, ttsMs: [] };
  /** Chunks are prepared one after another (cap and order), then synthesized up to `limit` at a time and delivered in order. */
  let prep: Promise<void> = Promise.resolve();
  let limit = REPLY_PARALLEL;
  let active = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    while (active < limit && waiting.length) waiting.shift()!();
  };
  /** The audio of chunk `n`, made when a slot is free; null when the turn died before it started. */
  function synthAhead(n: number, text: string, cfg: TtsConfig): Promise<Uint8Array | null> {
    return new Promise((resolve, reject) => {
      waiting.push(() => {
        if (dead) return resolve(null);
        active++;
        const t0 = c.now();
        c.synth(cfg, text).then(
          (audio) => {
            timing.ttsMs[n] = c.now() - t0;
            if (n === 0) timing.firstClipReadyAt = c.now();
            resolve(audio);
          },
          (err: unknown) => {
            if (err instanceof TtsError && err.code === "rate") limit = 1; // the provider is at its limit: one at a time for the rest of the turn
            reject(err);
          },
        ).finally(() => ((active -= 1), next()));
      });
      next();
    });
  }
  /** Delivers chunk `n` in the engine's queue, after its audio is made; skipped once the turn is dead (it does not wait for the audio then). */
  async function deliverChunk(n: number, text: string, cfg: TtsConfig, audio:Promise<Uint8Array | null> | null): Promise<void> {
    if (!dead) await audio?.then(() => {}, () => {}); // a failure is reported by `guarded` below, with the engine's rules
    if (dead || !ctx) return;
    const ok = await c.guarded(ctx.where, cfg, text, { ...tag, seq: n, ...(audio ? { audio: audio as Promise<Uint8Array> } : {}) });
    if (!ok) return void ((why = c.problem().error ?? "it did not play"), (dead = true)); // a failed chunk stops the rest of the turn
    spoken = true;
    if (ctx.where !== "browser") return;
    d.floor.sent(turn, text);
    timing.firstClipSentAt ??= c.now();
  }

  /** Settled at the first chunk, in the turn's own order: readiness, the one cap hit for the turn, the language and the voice for the whole
   *  reply, and the floor (an older reply still being read out stops here). */
  async function open(first: string): Promise<Ctx | null> {
    const r = await d.ready(scope);
    if ("why" in r) return (why = r.why), null;
    d.hit();
    const secrets = await c.secrets().catch(() => [] as string[]); // an unreadable vault still gets the pattern masking
    const redact = createRedactor(() => secrets);
    const lang = r.s.lang ? c.textLang(r.s) : plainLang(redact(first));
    const cutOther = d.floor.take(turn, () => void ((dead = true), (cut = true)));
    const ours = c.langOf(r.s); // the bridge is in the owner's language (voice.lang, else ownerLanguage)
    const lead = cutOther && o.bridge ? `${BRIDGE[ours]} ` : "";
    // A reply in a language the bridge doesn't exist in: the bridge is spoken on its own, in its own language.
    const leadCfg = lead && lang !== "id" && lang !== "en" ? await c.ttsCfg(r.s, r.token, ours) : null;
    return { where: r.where, cfg: await c.ttsCfg(r.s, r.token, lang), redact, lead, leadCfg };
  }
  /** Queues one clip of the turn. This Mac plays one sentence while it makes the next (voice.host.ts playSentences); a tab gets clips made ahead. */
  function queue(text: string, cfg: TtsConfig): void {
    const n = seq++;
    timing.chunks++;
    const audio = ctx!.where === "browser" ? synthAhead(n, text, cfg) : null;
    audio?.catch(() => {}); // reported where it is delivered
    void c.serial(() => deliverChunk(n, text, cfg, audio)).catch(fail);
  }
  async function speakChunk(chunk: string): Promise<void> {
    if (dead) return;
    ctx ??= await open(chunk);
    if (!ctx) return void (dead = true);
    let text = cleanForSpeech(ctx.redact(chunk), REPLY_CHUNK_MAX_CHARS);
    if (chars + text.length > REPLY_STREAM_MAX_CHARS) {
      dead = true; // the cap: this chunk is cut, nothing after it is read
      text = cleanForSpeech(ctx.redact(chunk), Math.min(REPLY_CHUNK_MAX_CHARS, REPLY_STREAM_MAX_CHARS - chars));
    }
    if (!text) return;
    chars += text.length;
    if (seq === 0 && ctx.leadCfg) queue(ctx.lead.trim(), ctx.leadCfg);
    else if (seq === 0) text = ctx.lead + text; // the bridge rides in the first chunk's own speech request
    queue(text, ctx.cfg);
  }
  const fail = (err: unknown) => void ((dead = true), (why = err instanceof Error ? err.message.slice(0, 200) : "voice failed"));
  function close(): void {
    if (closed) return;
    closed = true;
    done = prep.then(() => c.serial(async () => {
      if (ctx && !cut) await c.guarded(ctx.where, ctx.cfg, "", { ...tag, seq, end: true }); // the tab stops waiting for more; no audio, browser route only
      d.floor.done(turn);
      if (ctx?.where === "browser" && timing.chunks) c.timings.add(timing);
      return spoken ? { spoken: true, where: ctx!.where } : no(why ?? "nothing in the reply can be read out");
    })).catch((err: unknown): SpeakResult => (fail(err), no(why!)));
  }
  let done: Promise<SpeakResult> = new Promise(() => {});
  return {
    say: (chunk) => void (prep = prep.then(() => speakChunk(chunk)).catch(fail)),
    end: close,
    cancel: () => ((dead = true), close()),
    get done() { return done; },
  };
}
