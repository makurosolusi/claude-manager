import { afterEach, expect, test } from "bun:test";
import { CUE, SENT_CUE, playCue, playSentCue } from "../src/web/lib/conversation.cue.ts";

// The "your turn" tone against a fake AudioContext: a soft sine scheduled on the given context, and the promise ends after it.

const g = globalThis as Record<string, unknown>;
const savedTimeout = g.setTimeout;
afterEach(() => { g.setTimeout = savedTimeout; });

function fakeCtx() {
  const log: string[] = [];
  const param = (name: string) => ({
    value: 0,
    setValueAtTime: (v: number, t: number) => log.push(`${name} set ${v} @${t.toFixed(3)}`),
    linearRampToValueAtTime: (v: number, t: number) => log.push(`${name} ramp ${v} @${t.toFixed(3)}`),
  });
  const osc = { type: "", frequency: param("freq"), connect: (n: unknown) => log.push(`osc->${n === gain ? "gain" : "?"}`), start: (t: number) => log.push(`start @${t}`), stop: (t: number) => log.push(`stop @${t.toFixed(3)}`) };
  const destination = {};
  const gain = { gain: param("gain"), connect: (n: unknown) => log.push(`gain->${n === destination ? "out" : "?"}`) };
  const ctx = { currentTime: 2, destination, createOscillator: () => osc, createGain: () => gain };
  return { ctx: ctx as unknown as AudioContext, osc, log };
}

test("a soft short sine on the given context, resolving only after it has ended", async () => {
  const waits: number[] = [];
  let fire: (() => void) | null = null;
  g.setTimeout = (fn: () => void, ms: number) => { waits.push(ms); fire = fn; return 1; };
  const { ctx, osc, log } = fakeCtx();
  let done = false;
  void playCue(ctx).then(() => { done = true; });
  expect(osc.type).toBe("sine");
  expect(osc.frequency.value).toBe(CUE.hz);
  expect(log).toContain("start @2");
  expect(log).toContain(`stop @${(2 + CUE.ms / 1000).toFixed(3)}`);
  expect(log).toContain(`gain ramp ${CUE.gain} @${(2 + CUE.fadeMs / 1000).toFixed(3)}`);
  expect(log).toContain(`gain ramp 0 @${(2 + CUE.ms / 1000).toFixed(3)}`);
  expect(log).toEqual(expect.arrayContaining(["osc->gain", "gain->out"]));
  expect(CUE.gain).toBeLessThanOrEqual(0.2);
  expect(waits).toEqual([CUE.waitMs]);
  expect(CUE.waitMs).toBeGreaterThanOrEqual(CUE.ms);
  await Promise.resolve();
  expect(done).toBe(false);
  fire!();
  await Promise.resolve();
  expect(done).toBe(true);
});

test("the sent tone is two soft descending notes, in sequence, at other pitches than the turn tone", () => {
  const starts: number[] = [];
  const hzs: number[] = [];
  const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} };
  const ctx = { currentTime: 1, destination: {}, createGain: () => ({ gain: param, connect() {} }),
    createOscillator: () => { const f = { ...param }; return { type: "", frequency: f, connect() {}, start: (t: number) => { starts.push(t); hzs.push(f.value); }, stop() {} }; } };
  playSentCue(ctx as unknown as AudioContext);
  expect(hzs).toEqual([...SENT_CUE.hz]);
  expect(hzs[0]!).toBeGreaterThan(hzs[1]!);
  expect(hzs).not.toContain(CUE.hz);
  expect(starts[1]! - starts[0]!).toBeCloseTo(SENT_CUE.noteMs / 1000, 5);
  expect(SENT_CUE.gain).toBeLessThanOrEqual(0.2);
  expect(() => playSentCue({} as AudioContext)).not.toThrow();
});

test("a context that can't make a tone resolves at once", async () => {
  await expect(playCue({} as AudioContext)).resolves.toBeUndefined();
  const broken = { currentTime: 0, createOscillator: () => { throw new Error("closed"); } } as unknown as AudioContext;
  await expect(playCue(broken)).resolves.toBeUndefined();
});
