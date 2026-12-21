import { describe, expect, test } from "bun:test";
import { echoDb, echoStats, linesOf, modeOf, p95, quantile, talkStats, TALK, verdictOf, type EchoStats, type Sample, type TalkoverResult } from "../src/web/lib/talkover.check.ts";
import { createProbs } from "../src/web/lib/vad.probe.ts";

const s = (t: number, rms: number, play: number, prob: number | null, step: Sample["step"] = "none"): Sample => ({ t, rms, play, prob, step });
const quietEcho: EchoStats = { db: -32, probP95: 0.1, speechShare: 0, falseTriggers: 0, ticks: 120 };

/** A run that passes; each test breaks one thing. */
function base(): Omit<TalkoverResult, "verdict" | "mode"> {
  return {
    at: "2026-12-22T00:00:00.000Z", ua: "test", vad: "neural",
    mic: { ec: "true", agc: false, ns: true, rate: 48000, state: "live", muted: false, label: "mic", rms: 0.003, live: true },
    r1: { all: { ec: "all", state: "ended", muted: false, rms: 0, live: false }, on: { ec: "true", state: "live", muted: false, rms: 0.003, live: true } },
    quiet: { rms: 0.002, probP95: 0.05 },
    echo: { direct: quietEcho, loopback: null },
    path: "direct",
    talk: { onsetMs: 400, duckMs: 300, cutMs: 700, ownerProb: 0.8, frames: 900, dropped: 9 },
  };
}

describe("measures", () => {
  test("quantile is nearest rank; p95 of 1..100 is 95; empty is null", () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(p95(xs)).toBe(95);
    expect(quantile([3, 1, 2], 0.5)).toBe(2);
    expect(quantile([], 0.5)).toBeNull();
  });

  test("echo dB is 20·log10(mic/play), floored, null with nothing playing", () => {
    expect(echoDb(0.01, 0.1)).toBe(-20);
    expect(echoDb(0.001, 0.1)).toBe(-40);
    expect(echoDb(0, 0.1)).toBe(TALK.MIN_DB);
    expect(echoDb(0.01, 0)).toBeNull();
  });

  test("an echo pass: level where the reply sounds, prob p95, share at or above 0.6, interrupts it caused", () => {
    const st = echoStats([s(0, 0.5, 0, 0.1), s(50, 0.01, 0.1, 0.2), s(100, 0.01, 0.1, 0.7, "duck"), s(150, 0.01, 0.1, null)]);
    expect(st).toEqual({ db: -20, probP95: 0.7, speechShare: 0.33, falseTriggers: 1, ticks: 4 });
  });

  test("talk-over: onset after the prompt, duck and cut from the onset, his median prob in between", () => {
    const samples = [s(1000, 0, 0.1, 0.9), s(2000, 0, 0.1, 0.3), s(2400, 0, 0.1, 0.6), s(2700, 0, 0.1, 0.7, "duck"), s(3000, 0, 0.1, 0.8), s(3100, 0, 0.1, 0.9, "cut"), s(3200, 0, 0.1, 0.1)];
    expect(talkStats(samples, 2000, { frames: 100, dropped: 2 })).toEqual({ onsetMs: 400, duckMs: 300, cutMs: 700, ownerProb: 0.7, frames: 100, dropped: 2 });
  });

  test("talk-over with no voice heard: no onset, no cut", () => {
    expect(talkStats([s(2500, 0, 0.1, 0.2, "cut")], 2000, { frames: 0, dropped: 0 })).toMatchObject({ onsetMs: null, cutMs: null, ownerProb: null });
  });

  test("the probe counts frames and those dropped while the model is busy", () => {
    const probs = createProbs({ prob: () => new Promise<number>(() => {}) }); // never answers: the backlog fills
    for (let i = 0; i < 10; i++) probs.frame(new Float32Array(512));
    expect(probs.stats()).toEqual({ frames: 10, dropped: 6 });
  });
});

describe("verdict", () => {
  test("PASS when the mic is live, the echo is quiet and the cut came in time; the path is the saved mode", () => {
    const v = verdictOf(base());
    expect(v.pass).toBe(true);
    expect(modeOf({ ...base(), verdict: v })).toBe("direct");
  });

  const fails: [string, (r: ReturnType<typeof base>) => void, RegExp][] = [
    ["a dead mic", (r) => { r.mic = { ...r.mic, live: false, state: "ended" }; }, /gave no sound.*ended/],
    ["no model", (r) => { r.echo.direct = { ...quietEcho, probP95: null }; }, /did not run/],
    ["echo that sounds like speech", (r) => { r.echo.direct = { ...quietEcho, probP95: 0.5 }; }, /sounds like speech/],
    ["a false interrupt", (r) => { r.echo.direct = { ...quietEcho, falseTriggers: 2 }; }, /by itself \(2×\)/],
    ["his voice unheard", (r) => { r.talk = { ...r.talk, onsetMs: null, cutMs: null }; }, /not heard/],
    ["no cut", (r) => { r.talk = { ...r.talk, cutMs: null }; }, /did not stop/],
    ["a late cut", (r) => { r.talk = { ...r.talk, cutMs: 1600 }; }, /1\.6 s after/],
  ];
  for (const [name, breakIt, reason] of fails) {
    test(`FAIL on ${name}, and talk-over is saved off`, () => {
      const r = base();
      breakIt(r);
      const v = verdictOf(r);
      expect(v.pass).toBe(false);
      expect(v.reason).toMatch(reason);
      expect(modeOf({ ...r, verdict: v })).toBe("off");
    });
  }

  test("the loopback path is judged on its own echo", () => {
    const r = { ...base(), path: "loopback" as const, echo: { direct: { ...quietEcho, probP95: 0.9 }, loopback: quietEcho } };
    expect(verdictOf(r).pass).toBe(true);
  });
});

describe("result lines", () => {
  test("show the granted mode, echo dB, his prob, time to cut, dropped frames, R1 and the verdict last", () => {
    const r = base();
    const lines = linesOf({ ...r, verdict: verdictOf(r), mode: "direct" });
    const text = lines.map((l) => l.text).join("\n");
    expect(text).toContain('echo cancellation "true" granted');
    expect(text).toContain("Echo, direct: -32 dB, speech probability p95 0.1");
    expect(text).toContain("speech probability 0.8");
    expect(text).toContain("cut after 0.70 s");
    expect(text).toContain("dropped 9 (1%)");
    expect(text).toContain("Root cause R1 confirmed");
    expect(lines.at(-1)).toEqual({ tone: "ok", text: "PASS: You can talk over replies (direct path)." });
  });

  test("a FAIL line carries the reason and the advice", () => {
    const r = base();
    r.mic.live = false;
    const last = linesOf({ ...r, verdict: verdictOf(r), mode: "off" }).at(-1)!;
    expect(last.tone).toBe("bad");
    expect(last.text).toMatch(/^FAIL: .*headphones/);
  });
});
