import { beforeAll, describe, expect, test } from "bun:test";
import * as ort from "onnxruntime-web/wasm";
import { vadSources } from "../src/server/vad.assets.ts";
import { sileroModel, VAD_FILES, VAD_FRAME, VAD_RATE, type SpeechModel } from "../src/web/lib/vad.silero.ts";

// The real Silero v5 model through onnxruntime-web's WebAssembly build, in Bun (T-886): it loads from the files the dashboard serves and
// scores frames. Synthetic audio only: no mic, no provider.

let session: ort.InferenceSession;
beforeAll(async () => {
  const files = vadSources();
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = await Bun.file(files.get(VAD_FILES.wasm)!).arrayBuffer();
  session = await ort.InferenceSession.create(await Bun.file(files.get(VAD_FILES.model)!).bytes());
}, 30_000);

/** The probabilities of `samples`, frame by frame. */
async function probs(model: SpeechModel, samples: Float32Array): Promise<number[]> {
  const out: number[] = [];
  for (let at = 0; at + VAD_FRAME <= samples.length; at += VAD_FRAME) out.push(await model.prob(samples.slice(at, at + VAD_FRAME)));
  return out;
}

/** A vowel-like buzz: a gliding pitch, harmonics shaped by two formants, and a syllable rhythm. */
function voiced(seconds: number): Float32Array {
  const out = new Float32Array(seconds * VAD_RATE);
  const formant = (f: number) => Math.exp(-(((f - 700) / 150) ** 2)) + 0.6 * Math.exp(-(((f - 1200) / 200) ** 2)) + 0.05;
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / VAD_RATE;
    const f0 = 130 + 20 * Math.sin(2 * Math.PI * 0.7 * t);
    phase += (2 * Math.PI * f0) / VAD_RATE;
    let s = 0;
    for (let h = 1; h * f0 < 3500; h++) s += formant(h * f0) * Math.sin(h * phase) / Math.sqrt(h);
    out[i] = 0.12 * s * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t));
  }
  return out;
}

function noise(seconds: number, level: number): Float32Array {
  let seed = 7;
  return Float32Array.from({ length: seconds * VAD_RATE }, () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return (seed / 2 ** 31 - 0.5) * 2 * level; });
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

describe("Silero VAD v5 model", () => {
  test("loads with the inputs the detector feeds", () => {
    expect(session.inputNames).toEqual(["input", "state", "sr"]);
    expect(session.outputNames).toEqual(["output", "stateN"]);
  });

  test("silence and steady noise score low; every probability is in [0, 1]", async () => {
    const silence = await probs(sileroModel(ort, session), new Float32Array(VAD_RATE));
    const hiss = await probs(sileroModel(ort, session), noise(2, 0.05));
    for (const p of [...silence, ...hiss]) expect(p >= 0 && p <= 1).toBe(true);
    expect(Math.max(...silence)).toBeLessThan(0.1);
    expect(mean(hiss)).toBeLessThan(0.2);
  }, 30_000);

  test("a voiced, formant-shaped buzz scores clearly higher than noise (about 0.6 against 0.01 when measured)", async () => {
    const buzz = await probs(sileroModel(ort, session), voiced(2));
    const hiss = await probs(sileroModel(ort, session), noise(2, 0.05));
    for (const p of buzz) expect(p >= 0 && p <= 1).toBe(true);
    expect(mean(buzz)).toBeGreaterThan(0.4);
    expect(mean(buzz)).toBeGreaterThan(mean(hiss) + 0.3);
  }, 30_000);
});
