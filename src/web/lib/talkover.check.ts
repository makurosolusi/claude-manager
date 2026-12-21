import { BARGE, createBargeIn, type BargeStep } from "@/lib/conversation.bargein.ts";
import { bargeStream, hear, levelOf, loadClip, micReport, type MicReport } from "@/lib/conversation.mic.ts";
import { createReplyOut, type ReplyOut } from "@/lib/conversation.out.ts";
import { playLevel } from "@/lib/conversation.play.ts";
import { CONV, rmsOf } from "@/lib/conversation.vad.ts";
import { mouthTap } from "@/lib/companion.mouth.ts";
import { vadStatus } from "@/lib/vad.silero.ts";
import type { CheckLine } from "@/lib/voice.abilities.ts";
import { testVoice } from "@/lib/voice.client.ts";
import { traceInfo, traceTick } from "@/lib/voice.trace.ts";

// The talk-over test (T-877, docs/plans/barge-in-root-t877.md section 4): about 40 s on the owner's own mic and speakers, measuring why
// talking over a spoken reply does or does not work. Pure measures first (echoDb, quantile, echoStats, talkStats, verdictOf, linesOf),
// then the browser glue (runTalkover) that opens the mic as the conversation does and plays the test sentence on loop.

export const TALK = {
  /** The mic check, and when within it the granted settings are read. */
  MIC_CHECK_MS: 2000,
  SETTLE_MS: 500,
  /** Each extra mic ("all", then true) is listened to this long while the test sentence plays (root cause R1). */
  PROBE_MS: 2000,
  QUIET_MS: 3000,
  /** Each echo pass (direct, loopback) with the owner silent. */
  ECHO_MS: 6000,
  TALK_MS: 10_000,
  /** In the talk-over pass, the owner is asked to speak this long after the sentence starts. */
  PROMPT_AT_MS: 2000,
  /** A mic at or below this level (RMS) gives digital silence: dead. */
  LIVE_RMS: 1e-5,
  /** PASS needs the echo's speech probability p95 below this on the chosen path. */
  ECHO_PROB_MAX: 0.5,
  /** The share of echo ticks at or above this probability is reported (the new trigger level, plan section 2). */
  SPEECH_PROB: 0.6,
  /** The owner's voice starts at the first tick at or above this probability after the prompt. */
  ONSET_PROB: 0.5,
  /** PASS needs the reply cut this soon after his voice starts. */
  CUT_MAX_MS: 1500,
  /** Echo levels are floored here (a silent mic). */
  MIN_DB: -100,
} as const;

/** Where the talk-over mode is kept for the conversation (plan section 2, fallbacks). */
export const TALKOVER_KEY = "cm.voice.talkover";
export type TalkoverMode = "loopback" | "direct" | "headphones" | "off";

export interface Sample { t: number; rms: number; play: number; prob: number | null; step: BargeStep }
export type MicProbe = { ec: string; state: string; muted: boolean; rms: number; live: boolean } | { error: string };
export interface EchoStats { db: number | null; probP95: number | null; speechShare: number | null; falseTriggers: number; ticks: number }
export interface TalkStats { onsetMs: number | null; duckMs: number | null; cutMs: number | null; ownerProb: number | null; frames: number; dropped: number }
export interface Verdict { pass: boolean; reason: string; advice: string }
export interface TalkoverResult {
  at: string; ua: string; vad: string;
  mic: MicReport & { rms: number; live: boolean };
  r1: { all: MicProbe; on: MicProbe };
  quiet: { rms: number; probP95: number | null };
  echo: { direct: EchoStats; loopback: EchoStats | null };
  path: "direct" | "loopback";
  talk: TalkStats;
  verdict: Verdict;
  mode: TalkoverMode;
}

const round = (x: number, digits: number): number => Number(x.toFixed(digits));
const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const probsOf = (s: readonly Sample[]): number[] => s.flatMap((x) => (x.prob === null ? [] : [x.prob]));

/** The `q` quantile of `xs` (nearest rank); null when empty. */
export function quantile(xs: readonly number[], q: number): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}
export const p95 = (xs: readonly number[]): number | null => quantile(xs, 0.95);

/** How loud the mic is next to the reply leaving for the speakers, in dB (20·log10 mic/play); null when nothing played. */
export function echoDb(mic: number, play: number): number | null {
  if (play <= 0) return null;
  return mic <= 0 ? TALK.MIN_DB : round(Math.max(TALK.MIN_DB, 20 * Math.log10(mic / play)), 1);
}

/** One echo pass (the owner silent): the echo's level where the reply sounds, its speech probability, and the interrupts it caused. */
export function echoStats(samples: readonly Sample[]): EchoStats {
  const sounding = samples.filter((s) => s.play >= BARGE.PLAY_MIN);
  const probs = probsOf(samples);
  const p = p95(probs);
  return {
    db: sounding.length ? echoDb(mean(sounding.map((s) => s.rms)), mean(sounding.map((s) => s.play))) : null,
    probP95: p === null ? null : round(p, 2),
    speechShare: probs.length ? round(probs.filter((x) => x >= TALK.SPEECH_PROB).length / probs.length, 2) : null,
    falseTriggers: samples.filter((s) => s.step === "duck" || s.step === "cut").length,
    ticks: samples.length,
  };
}

/** The talk-over pass: when his voice starts after the prompt at `promptAt`, the duck and the cut after that, and his speech
 *  probability while he talks over the reply (median, onset to cut). */
export function talkStats(samples: readonly Sample[], promptAt: number, frames: { frames: number; dropped: number }): TalkStats {
  const after = samples.filter((s) => s.t >= promptAt);
  const onset = after.find((s) => s.prob !== null && s.prob >= TALK.ONSET_PROB)?.t ?? null;
  const at = (step: BargeStep) => after.find((s) => s.step === step && onset !== null && s.t >= onset)?.t ?? null;
  const duck = at("duck"), cut = at("cut");
  const over = onset === null ? [] : after.filter((s) => s.t >= onset && (cut === null || s.t <= cut));
  const owner = quantile(probsOf(over), 0.5);
  return {
    onsetMs: onset === null ? null : Math.round(onset - promptAt),
    duckMs: onset === null || duck === null ? null : Math.round(duck - onset),
    cutMs: onset === null || cut === null ? null : Math.round(cut - onset),
    ownerProb: owner === null ? null : round(owner, 2),
    ...frames,
  };
}

const HEADPHONES = "Use headphones, or stop a reply with a tap or Space.";
/** PASS when the mic is live, the echo on the chosen path is not speech and caused no interrupt, and his voice cut the reply in time;
 *  else FAIL with the first reason that failed. */
export function verdictOf(r: Omit<TalkoverResult, "verdict" | "mode">): Verdict {
  const echo = r.echo[r.path] ?? r.echo.direct;
  const fail = (reason: string, advice = HEADPHONES): Verdict => ({ pass: false, reason, advice });
  if (!r.mic.live) return fail(`The conversation's mic gave no sound (echo cancellation "${r.mic.ec}", ${r.mic.state}${r.mic.muted ? ", muted" : ""}).`);
  if (echo.probP95 === null) return fail(`The voice detection model did not run (${r.vad}).`, "Reload the page and run the test again.");
  if (echo.probP95 >= TALK.ECHO_PROB_MAX) return fail(`The reply's echo sounds like speech (probability ${echo.probP95}).`);
  if (echo.falseTriggers > 0) return fail(`The reply's echo set off the interrupt by itself (${echo.falseTriggers}×).`);
  if (r.talk.onsetMs === null) return fail("Your voice was not heard while the reply played.", `Speak up, closer to the mic. ${HEADPHONES}`);
  if (r.talk.cutMs === null) return fail("Your voice did not stop the reply.");
  if (r.talk.cutMs > TALK.CUT_MAX_MS) return fail(`The reply stopped ${(r.talk.cutMs / 1000).toFixed(1)} s after you started (limit ${TALK.CUT_MAX_MS / 1000} s).`);
  return { pass: true, reason: `You can talk over replies (${r.path} path).`, advice: "" };
}

const num = (x: number | null, unit = ""): string => (x === null ? "n/a" : `${x}${unit}`);
const secs = (ms: number | null): string => (ms === null ? "n/a" : `${(ms / 1000).toFixed(2)} s`);
const probeText = (p: MicProbe): string =>
  "error" in p ? `could not open (${p.error})` : `${p.live ? "live" : "dead"}, granted "${p.ec}", ${p.state}${p.muted ? ", muted" : ""}, level ${p.rms}`;
const live = (p: MicProbe): boolean | null => ("error" in p ? null : p.live);

/** The result as the settings checklist shows it, the verdict last. */
export function linesOf(r: TalkoverResult): CheckLine[] {
  const echoLine = (name: string, e: EchoStats): CheckLine => ({
    tone: e.probP95 !== null && e.probP95 < TALK.ECHO_PROB_MAX && e.falseTriggers === 0 ? "ok" : "bad",
    text: `Echo, ${name}: ${num(e.db, " dB")}, speech probability p95 ${num(e.probP95)}, ${num(e.speechShare === null ? null : Math.round(e.speechShare * 100), "%")} of ticks ≥ ${TALK.SPEECH_PROB}, ${e.falseTriggers} false interrupts.`,
  });
  const r1 = live(r.r1.all) === false && live(r.r1.on) === true ? " Root cause R1 confirmed: \"all\" is dead, true works." : "";
  const t = r.talk;
  const pct = t.frames ? ` (${round((t.dropped / t.frames) * 100, 1)}%)` : "";
  return [
    { tone: r.mic.live ? "ok" : "bad", text: `Mic: echo cancellation "${r.mic.ec}" granted, ${r.mic.live ? "live" : "no sound"} (level ${r.mic.rms}).` },
    { tone: r1 ? "bad" : "info", text: `Mic with "all": ${probeText(r.r1.all)}. With true: ${probeText(r.r1.on)}.${r1}` },
    echoLine("direct", r.echo.direct),
    r.echo.loopback ? echoLine("loopback", r.echo.loopback) : { tone: "info", text: "Echo, loopback: it did not connect, so replies play directly." },
    { tone: "info", text: `Your voice during the reply: heard after ${secs(t.onsetMs)}, speech probability ${num(t.ownerProb)}, ducked after ${secs(t.duckMs)}, cut after ${secs(t.cutMs)}.` },
    { tone: "info", text: `Voice detection frames: ${t.frames}, dropped ${t.dropped}${pct}.` },
    { tone: r.verdict.pass ? "ok" : "bad", text: r.verdict.pass ? `PASS: ${r.verdict.reason}` : `FAIL: ${r.verdict.reason} ${r.verdict.advice}` },
  ];
}

/** The mode the conversation keeps: the passing path, else open-mic talk-over off (tap or Space still stop a reply). */
export const modeOf = (r: Omit<TalkoverResult, "mode">): TalkoverMode => (r.verdict.pass ? r.path : "off");

// ---- Browser glue ----

export interface TalkoverUi { prompt(text: string): void; signal?: AbortSignal }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Calls `each` every CONV.TICK_MS for `ms` (time since the start); stops early when it returns true. */
async function ticks(ms: number, signal: AbortSignal | undefined, each: (t: number) => boolean | void): Promise<void> {
  const start = performance.now();
  for (let t = 0; t < ms; t = performance.now() - start) {
    if (signal?.aborted) throw new Error("the talk-over test was stopped");
    await wait(CONV.TICK_MS);
    if (each(performance.now() - start) === true) return;
  }
}

const openMic = (echoCancellation: boolean | string) =>
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation, noiseSuppression: true, autoGainControl: false } as MediaTrackConstraints });
const stopStream = (s: MediaStream) => s.getTracks().forEach((t) => t.stop());
const isLive = (r: MicReport, rms: number) => r.state === "live" && !r.muted && rms > TALK.LIVE_RMS;

/** The test sentence on loop through the reply's path (a gain, then the companion's mouth analyser, which playLevel reads). */
function loopClip(ctx: AudioContext, clip: AudioBuffer) {
  const gain = ctx.createGain();
  gain.connect(mouthTap(ctx));
  const src = ctx.createBufferSource();
  src.buffer = clip;
  src.loop = true;
  src.connect(gain);
  src.start();
  let on = true;
  return {
    volume: (v: number) => { gain.gain.value = v; },
    stop() { if (!on) return; on = false; src.stop(); src.disconnect(); gain.disconnect(); },
  };
}

/** A second mic opened with `ec` for TALK.PROBE_MS: did it stay live and give sound? */
async function probeMic(ctx: AudioContext, ec: boolean | string, signal?: AbortSignal): Promise<MicProbe> {
  let stream: MediaStream;
  try {
    stream = await openMic(ec);
  } catch (err) {
    return { error: `${(err as Error)?.name ?? "Error"}: ${(err as Error)?.message ?? String(err)}` };
  }
  let ended = false;
  stream.getAudioTracks()[0]?.addEventListener("ended", () => { ended = true; });
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const levels: number[] = [];
  try {
    await ticks(TALK.PROBE_MS, signal, () => { analyser.getFloatTimeDomainData(buf); levels.push(rmsOf(buf)); });
    const r = micReport(stream);
    const rms = round(mean(levels), 5);
    return { ec: r.ec, state: ended ? "ended" : r.state, muted: r.muted, rms, live: !ended && isLive(r, rms) };
  } finally {
    source.disconnect();
    stopStream(stream);
  }
}

/** Runs the whole test; `ui.prompt` gets each instruction. Call it from the click that starts the test: the audio is made and resumed
 *  before the first wait, while that gesture counts. Throws (with the step) when it can't go on: no test sentence, no mic. */
export async function runTalkover(ui: TalkoverUi): Promise<TalkoverResult> {
  const { signal } = ui;
  const ctx = new AudioContext();
  const closers: (() => void)[] = [];
  try {
    await ctx.resume();
    ui.prompt("Getting the test sentence…");
    const made = await testVoice("here");
    if (!made.ok || !made.id) throw new Error(`the test sentence could not be made: ${made.error ?? "no clip"}`);
    const clip = await loadClip(made.id, ctx, () => ctx);
    if (!clip) throw new Error("the test sentence could not be played");

    ui.prompt("Checking the mic. Stay silent.");
    let stream = await bargeStream();
    closers.push(() => stopStream(stream));
    let m = levelOf(ctx, stream);
    closers.push(() => { m.probe.close(); m.source.disconnect(); });
    await wait(TALK.SETTLE_MS);
    const report = micReport(stream);
    const levels: number[] = [];
    await ticks(TALK.MIC_CHECK_MS - TALK.SETTLE_MS, signal, () => { levels.push(hear(m).rms); });
    const micRms = round(mean(levels), 5);
    const mic = { ...report, rms: micRms, live: isLive(report, micRms) };
    traceInfo("talkover mic", { ...mic });

    ui.prompt("Stay silent while the voice plays.");
    const probing = loopClip(ctx, clip);
    const r1 = { all: await probeMic(ctx, "all", signal), on: await probeMic(ctx, true, signal) };
    probing.stop();
    if (!mic.live) { // the conversation's mic is dead: measure the rest on a plain echo-cancelled one so the numbers still come
      m.probe.close();
      m.source.disconnect();
      stopStream(stream);
      stream = await openMic(true);
      m = levelOf(ctx, stream);
    }

    ui.prompt("Stay silent.");
    const quietRms: number[] = [], quietProbs: number[] = [];
    m.probe.read();
    await ticks(TALK.QUIET_MS, signal, () => { const h = hear(m); quietRms.push(h.rms); if (h.prob !== null) quietProbs.push(h.prob); });
    const floor = mean(quietRms);
    const quietP = p95(quietProbs);
    const quiet = { rms: round(floor, 5), probP95: quietP === null ? null : round(quietP, 2) };

    /** One pass of the sentence on loop: each tick feeds the real talk-over detector; `onTick` acts on its answer (true ends the pass). */
    const pass = async (ms: number, onTick?: (s: Sample, player: ReturnType<typeof loopClip>) => boolean | void): Promise<Sample[]> => {
      const det = createBargeIn();
      const player = loopClip(ctx, clip);
      const samples: Sample[] = [];
      m.probe.read();
      try {
        await ticks(ms, signal, (t) => {
          const h = hear(m);
          const play = playLevel(ctx);
          const s: Sample = { t, rms: h.rms, play, prob: h.prob, step: det.feed(h, play, floor, t) };
          samples.push(s);
          traceTick(s);
          return onTick?.(s, player);
        });
      } finally {
        player.stop();
      }
      return samples;
    };

    ui.prompt("Stay silent while the voice plays (1 of 2).");
    const direct = echoStats(await pass(TALK.ECHO_MS));
    let out: ReplyOut | null = await createReplyOut(ctx, new Audio());
    closers.push(() => out?.close());
    let loopback: EchoStats | null = null;
    if (out.mode === "loopback") {
      ui.prompt("Stay silent while the voice plays (2 of 2).");
      loopback = echoStats(await pass(TALK.ECHO_MS));
    }
    const better = (a: EchoStats, b: EchoStats) => (a.probP95 ?? 1) + a.falseTriggers <= (b.probP95 ?? 1) + b.falseTriggers;
    const path = loopback && better(loopback, direct) ? "loopback" : "direct";
    if (path === "direct") { out.close(); out = null; }

    ui.prompt("Get ready: in 2 seconds, talk over the voice.");
    const talk = await pass(TALK.TALK_MS, (s, player) => {
      if (s.t >= TALK.PROMPT_AT_MS && s.t - CONV.TICK_MS < TALK.PROMPT_AT_MS) ui.prompt("Count aloud from 1 to 10 now.");
      if (s.step === "duck") player.volume(BARGE.DUCK);
      if (s.step === "restore") player.volume(1);
      return s.step === "cut";
    });
    const partial = {
      at: new Date().toISOString(), ua: navigator.userAgent, vad: vadStatus().mode, mic, r1, quiet,
      echo: { direct, loopback }, path, talk: talkStats(talk, TALK.PROMPT_AT_MS, m.probe.stats()),
    } satisfies Omit<TalkoverResult, "verdict" | "mode">;
    const withVerdict = { ...partial, verdict: verdictOf(partial) };
    const result: TalkoverResult = { ...withVerdict, mode: modeOf(withVerdict) };
    try { localStorage.setItem(TALKOVER_KEY, result.mode); } catch (err) { console.warn(`talk-over test: the mode could not be saved: ${(err as Error)?.message ?? String(err)}`); }
    traceInfo("talkover result", { pass: result.verdict.pass, reason: result.verdict.reason, mode: result.mode });
    return result;
  } finally {
    for (const close of closers.reverse()) close();
    void ctx.close().catch((err: unknown) => console.warn(`talk-over test: the audio could not close: ${(err as Error)?.message ?? String(err)}`));
  }
}
