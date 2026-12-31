import { describe, expect, test } from "bun:test";
import { createBargeIn } from "../src/web/lib/conversation.bargein.ts";
import { CONV, createVad, endWords, labelOf, rmsOf, speechWindows, thresholdOf, wavOf, type ConvState, type VadResult } from "../src/web/lib/conversation.vad.ts";

const LOUD = 0.2;
const QUIET = 0.002;

/** Feeds `level` every tick from `from` for `ms`; returns the results and the next time. */
function run(vad: ReturnType<typeof createVad>, from: number, ms: number, level: number): { out: VadResult[]; t: number } {
  const out: VadResult[] = [];
  let t = from;
  for (; t < from + ms; t += CONV.TICK_MS) out.push(vad.feed(level, t));
  return { out, t };
}

describe("voice activity", () => {
  test("rms of a frame", () => {
    expect(rmsOf(new Float32Array([]))).toBe(0);
    expect(rmsOf(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
  });

  test("speech, then 3 s of silence ends the turn", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 1000, QUIET);
    expect(r.out.every((x) => x === "quiet")).toBe(true);
    expect(vad.quiet(r.t)).toBeNull(); // no speech yet: no pause
    r = run(vad, r.t, 2000, LOUD);
    expect(r.out).toContain("speech");
    expect(r.out).not.toContain("end");
    expect(vad.quiet(r.t)).toBe(CONV.TICK_MS);
    const silence = run(vad, r.t, CONV.END_SILENCE_MS + 500, QUIET);
    const endAt = silence.out.indexOf("end");
    expect(endAt).toBeGreaterThan(0);
    // the closing silence is measured from the last loud frame (one tick before the silence starts)
    expect((endAt + 1) * CONV.TICK_MS).toBeGreaterThanOrEqual(CONV.END_SILENCE_MS);
    expect((endAt + 1) * CONV.TICK_MS).toBeLessThanOrEqual(CONV.END_SILENCE_MS + CONV.TICK_MS);
    expect(vad.heard()).toBeGreaterThanOrEqual(1900);
  });

  test("a 150 ms cough is not speech, and a short pause inside speech does not end the turn", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 500, QUIET);
    r = run(vad, r.t, 150, LOUD);
    expect(r.out.every((x) => x === "quiet")).toBe(true);
    r = run(vad, r.t, 3000, QUIET);
    expect(r.out.every((x) => x === "quiet")).toBe(true);
    expect(vad.heard()).toBe(0);
    r = run(vad, r.t, 600, LOUD);
    expect(r.out.at(-1)).toBe("speech");
    r = run(vad, r.t, 800, QUIET);
    expect(r.out).not.toContain("end");
    r = run(vad, r.t, 300, LOUD);
    expect(r.out.every((x) => x === "speech")).toBe(true);
  });

  test("nothing said for 15 s is idle; a 120 s turn is cut", () => {
    const idle = run(createVad(0), 0, CONV.IDLE_RESTART_MS + CONV.TICK_MS, QUIET);
    expect(idle.out.at(-1)).toBe("idle");
    expect(idle.out.indexOf("idle") * CONV.TICK_MS).toBe(CONV.IDLE_RESTART_MS);
    const long = run(createVad(0), 0, CONV.TURN_MAX_MS + 2 * CONV.TICK_MS, LOUD);
    expect(long.out.at(-1)).toBe("max");
  });

  test("the floor adapts to the room: a level loud in a quiet room is quiet in a noisy one", () => {
    expect(thresholdOf(null)).toBe(CONV.MIN_LEVEL);
    const noisy = createVad(0);
    run(noisy, 0, 5000, 0.012); // below the minimum level, so it feeds the floor
    expect(noisy.floor()!).toBeCloseTo(0.012, 3);
    expect(thresholdOf(noisy.floor())).toBeCloseTo(0.036, 3);
    const r = run(noisy, 5000, 1000, 0.03);
    expect(r.out).not.toContain("speech");
    const calm = createVad(0);
    run(calm, 0, 5000, QUIET);
    expect(run(calm, 5000, 1000, 0.03).out).toContain("speech");
    // the floor carries over to the next recording
    expect(createVad(0, noisy.floor()).floor()).toBe(noisy.floor());
  });

  test("the louder sound of his turn has its own least level; the room's noise and the probability decide as before", () => {
    const lifted = () => createVad(0, QUIET, null, 0, CONV.LIFTED_MIN_LEVEL);
    expect(run(lifted(), 0, 1000, 0.02).out).not.toContain("speech");
    expect(run(lifted(), 0, 1000, 0.035).out).toContain("speech");
    expect(run(createVad(0, QUIET), 0, 1000, 0.02).out).toContain("speech"); // the raw sound
    const sure = lifted();
    for (let t = 0; t < 1000; t += CONV.TICK_MS) sure.feed({ rms: 0.005, prob: 0.9 }, t);
    expect(sure.heard()).toBeGreaterThan(0);
    expect([thresholdOf(null), thresholdOf(null, CONV.LIFTED_MIN_LEVEL)]).toEqual([0.015, 0.03]);
    expect(thresholdOf(0.02, CONV.LIFTED_MIN_LEVEL)).toBeCloseTo(0.06);
  });
});

describe("end words", () => {
  test.each([
    ["stop", true], ["Stop.", true], ["Selesai dulu ya", true], ["berhenti", true], ["Sudah.", false], ["udahan", true], ["Cukup!", true],
    ["pakai teks", true], ["Text only.", true], ["End conversation", true], ["That's all.", true], ["That’s all", true], ["selesai percakapan", true],
    ["stop the build", false], ["sudah selesai belum?", false], ["please stop", false], ["", false], ["stopped", false],
  ])("%p -> %p", (text, want) => expect(endWords(text)).toBe(want));
});

test("plain words for every state", () => {
  const want: Record<ConvState, string> = {
    off: "", starting: "Starting…", listening: "Listening…", adding: "Still listening — add more", hearing: "Hearing you…", transcribing: "Writing down…", sending: "Sending…", thinking: "Waiting for the reply…", speaking: "Speaking…", paused: "Paused — say “manager lanjut”",
  };
  for (const [s, text] of Object.entries(want)) expect(labelOf(s as ConvState)).toBe(text);
});

describe("trimming a clip to its speech (T-882)", () => {
  const REC_AT = 1000;
  const PAD = CONV.TRIM_PAD_MS;

  test("leading and trailing silence is cut, the pad kept", () => {
    const vad = createVad(REC_AT);
    let r = run(vad, REC_AT, 1000, QUIET);
    r = run(vad, r.t, 1500, LOUD);
    r = run(vad, r.t, 3000, QUIET);
    const last = REC_AT + 2500 - CONV.TICK_MS; // the last loud frame
    expect(vad.segments()).toEqual([{ from: REC_AT + 1000, to: last }]);
    expect(speechWindows(vad.segments(), REC_AT, r.t - REC_AT)).toEqual([{ from: 1000 - PAD, to: last - REC_AT + PAD }]);
  });

  test("no speech frames (silence, or a click shorter than speech) gives nothing to send", () => {
    const vad = createVad(REC_AT);
    let r = run(vad, REC_AT, 1000, QUIET);
    r = run(vad, r.t, CONV.SPEECH_START_MS - CONV.TICK_MS, LOUD);
    r = run(vad, r.t, 1000, QUIET);
    expect(vad.segments()).toEqual([]);
    expect(speechWindows(vad.segments(), REC_AT, r.t - REC_AT)).toEqual([]);
  });

  test("speech at the clip's very edges stops at its ends", () => {
    expect(speechWindows([{ from: REC_AT + 100, to: REC_AT + 1950 }], REC_AT, 2000)).toEqual([{ from: 0, to: 2000 }]);
    expect(speechWindows([{ from: REC_AT - 400, to: REC_AT + 900 }], REC_AT, 2000)).toEqual([{ from: 0, to: 900 + PAD }]); // talked over a reply
  });

  test("a sentence over a reply is one window from its first sound, without a hole: alone, and joined by the word before it", () => {
    const d = createBargeIn();
    let cut = 1_000; // his first sound
    while (d.feed({ rms: 0.2, prob: 0.97 }, 0, null, cut) !== "cut") cut += CONV.TICK_MS;
    const { from } = d.decision()!;
    expect(from).toBe(1_000);
    for (const [began, paused] of [[from, cut], [330, 980]] as const) {
      const vad = createVad(0, null, began);
      const end = paused + 500;
      for (let t = paused; t <= end; t += CONV.TICK_MS) vad.feed({ rms: 0.2, prob: 0.97 }, t);
      expect(speechWindows(vad.segments(), 0, 5_000)).toEqual([{ from: began - CONV.TRIM_PAD_MS, to: end + CONV.TRIM_PAD_MS }]);
    }
  });

  test("a trimmed clip is 16-bit mono WAV", async () => {
    const wav = new Uint8Array(await wavOf(new Float32Array([0, 1, -1, 2]), 16_000).arrayBuffer());
    const view = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.slice(8, 16))).toBe("WAVEfmt ");
    expect([view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)]).toEqual([1, 16_000, 16, 8]);
    expect([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true))).toEqual([0, 0x7fff, -0x7fff, 0x7fff]);
  });
});
