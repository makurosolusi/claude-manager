import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { liftedOf } from "../src/web/lib/conversation.mic.ts";
import { framesOf, keepClock } from "../src/web/lib/vad.probe.ts";

// A browser slows an audio context that plays exact silence, and the microphone read on it loses half of its sound (T-2760). Every reader
// of the microphone keeps the context awake with a level nobody hears.

const g = globalThis as Record<string, unknown>;
const saved = g.AudioWorkletNode;
beforeEach(() => { g.AudioWorkletNode = class { port = { onmessage: null, postMessage() {} }; connect() {} disconnect() {} }; });
afterEach(() => { if (saved === undefined) delete g.AudioWorkletNode; else g.AudioWorkletNode = saved; });

function fakeCtx() {
  const destination = {};
  const sounds: { level: number; to: unknown; started: boolean }[] = [];
  const node = () => ({ connect() {}, disconnect() {} });
  const param = () => ({ value: 0 });
  const ctx = {
    destination, sounds,
    audioWorklet: { addModule: async () => undefined },
    createMediaStreamSource: node,
    createMediaStreamDestination: () => ({ ...node(), stream: { getTracks: () => [] }, channelCount: 2 }),
    createDynamicsCompressor: () => ({ ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createAnalyser: () => ({ ...node(), fftSize: 0, getFloatTimeDomainData() {} }),
    createConstantSource() {
      const s = { level: 1, to: null as unknown, started: false };
      sounds.push(s);
      return { offset: { set value(v: number) { s.level = v; } }, connect(to: unknown) { s.to = to; }, start() { s.started = true; } };
    },
  };
  return ctx as typeof ctx & AudioContext;
}

test("whoever reads the microphone keeps its context awake, once, far under hearing", async () => {
  const ctx = fakeCtx();
  await framesOf(ctx, ctx.createMediaStreamSource({} as MediaStream), () => undefined);
  await framesOf(ctx, ctx.createMediaStreamSource({} as MediaStream), () => undefined);
  expect(ctx.sounds).toHaveLength(1);
  const [s] = ctx.sounds;
  expect([s!.to, s!.started]).toEqual([ctx.destination, true]);
  expect(s!.level).toBeGreaterThan(0);
  expect(s!.level).toBeLessThanOrEqual(1e-5); // -100 dB
});

test("a turn that is recorded through the context keeps it awake before the speech detector is there", () => {
  const ctx = fakeCtx();
  liftedOf(ctx, { getTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream, null);
  expect(ctx.sounds.map((s) => s.to)).toEqual([ctx.destination]);
});

test("a microphone that closes ends its reader too: a browser keeps one that says it goes on for as long as the page lives", async () => {
  const nodes: { port: { onmessage: unknown } }[] = [], sent: unknown[] = [];
  g.AudioWorkletNode = class { port = { onmessage: null, postMessage: (m: unknown) => void sent.push(m) }; constructor() { nodes.push(this); } connect() {} disconnect() {} };
  const code: Blob[] = [];
  const url = spyOn(URL, "createObjectURL").mockImplementation((b) => { code.push(b as Blob); return "blob:code"; });
  const ctx = fakeCtx();
  const close = await framesOf(ctx, ctx.createMediaStreamSource({} as MediaStream), () => undefined).finally(() => url.mockRestore());
  expect(sent).toEqual([]);
  close();
  expect([nodes[0]!.port.onmessage, sent]).toEqual([null, ["end"]]);

  type Reader = { port: { onmessage: (() => void) | null }; process: (inputs: Float32Array[][]) => boolean };
  let Made: (new () => Reader) | null = null;
  class Base { port = { onmessage: null, postMessage() {} }; }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", await code[0]!.text())(Base, (_: string, made: new () => Reader) => { Made = made; }, 48_000);
  const reader = new Made!();
  expect(reader.process([[new Float32Array(128)]])).toBe(true);
  reader.port.onmessage!();
  expect(reader.process([[new Float32Array(128)]])).toBe(false);
});

test("a browser without that node works as before", () => {
  expect(() => keepClock({ destination: {} } as BaseAudioContext)).not.toThrow();
});
