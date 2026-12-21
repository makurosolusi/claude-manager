import type * as Ort from "onnxruntime-web";

// The neural voice-activity model (T-886, docs/research/full-duplex-barge-in-2026.md sections 3 and 5): Silero VAD v5 run by
// onnxruntime-web's WebAssembly build. The runtime, its .wasm and the model are served by the dashboard (src/server/vad.assets.ts),
// never a CDN, and loaded once per page on the first open mic. When any of it fails (an old browser, WebAssembly blocked) the
// detectors fall back to the RMS level (conversation.vad.ts); `vadStatus()` says which one runs, for Settings › Voice.

/** URL prefix the dashboard serves the files under. */
export const VAD_PREFIX = "/assets/vad/";
/** The served files: onnxruntime-web's wasm-only ESM build (its glue bundled in), its WebAssembly binary, and the Silero v5 model. */
export const VAD_FILES = { ort: "ort.wasm.bundle.min.mjs", wasm: "ort-wasm-simd-threaded.wasm", model: "silero_vad_v5.onnx" } as const;
/** Sample rate and frame size the model reads (512 samples = 32 ms). */
export const VAD_RATE = 16_000;
export const VAD_FRAME = 512;
/** Samples of the previous frame the v5 model sees before each frame (silero-vad's OnnxWrapper). */
const CONTEXT = 64;

/** The model for one stream: the speech probability (0..1) of each VAD_FRAME-sample frame, in order (it keeps state between frames). */
export interface SpeechModel { prob(frame: Float32Array): Promise<number> }
/** Loads the model once; each call of the result is a fresh model state for one stream. */
export type VadLoader = () => Promise<() => SpeechModel>;

export type VadStatus = { mode: "idle" } | { mode: "loading" } | { mode: "neural" } | { mode: "basic"; reason: string };

let status: VadStatus = { mode: "idle" };
let pending: Promise<(() => SpeechModel) | null> | null = null;

/** Which detector runs on this page: not tried yet, loading, the neural model, or the basic level detector (and why). */
export const vadStatus = (): VadStatus => status;

/** The line for Settings › Voice. */
export function vadStatusLine(s: VadStatus = status): string {
  if (s.mode === "neural") return "Voice detection: neural (Silero VAD)";
  if (s.mode === "basic") return `Voice detection: basic (model failed: ${s.reason})`;
  return s.mode === "loading" ? "Voice detection: loading the neural model…" : "Voice detection: neural, loads when the mic first opens";
}

/** The neural detector can't run here: the level decides from now on. Warns once per page with the reason. */
export function vadFailed(err: unknown): void {
  if (status.mode === "basic") return;
  const reason = err instanceof Error ? err.message : String(err);
  status = { mode: "basic", reason };
  console.warn(`[vad] neural voice detection is off, using the basic level detector: ${reason}`);
}

/** Loads the model once per page (`loader` for a test); null when it failed (then vadStatus() is "basic"). */
export function loadVad(loader: VadLoader = loadSilero): Promise<(() => SpeechModel) | null> {
  if (status.mode === "basic") return Promise.resolve(null);
  if (!pending) {
    status = { mode: "loading" };
    pending = loader().then(
      (make) => { status = { mode: "neural" }; return make; },
      (err: unknown) => { vadFailed(err); return null; },
    );
  }
  return pending;
}

/** Forgets the loaded model and the status (a test starts). */
export const resetVad = (): void => { status = { mode: "idle" }; pending = null; };

let chain: Promise<unknown> = Promise.resolve(); // one run at a time on the shared session

/** Silero v5 over `ort` with `session`: the model for one stream (`input` = 64 context samples + the frame, `state`, `sr`). */
export function sileroModel(ort: typeof Ort, session: Ort.InferenceSession): SpeechModel {
  let state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  const sr = new ort.Tensor("int64", BigInt64Array.from([BigInt(VAD_RATE)]), []);
  let context = new Float32Array(CONTEXT);
  const run = async (frame: Float32Array): Promise<number> => {
    const input = new Float32Array(CONTEXT + frame.length);
    input.set(context, 0);
    input.set(frame, CONTEXT);
    context = frame.slice(-CONTEXT);
    const out = await session.run({ input: new ort.Tensor("float32", input, [1, input.length]), state, sr });
    const next = out.stateN, p = out.output?.data[0];
    if (!next || typeof p !== "number") throw new Error("the model gave no speech probability");
    state = next as typeof state;
    return Math.min(1, Math.max(0, p));
  };
  return { prob: (frame) => { const p = chain.then(() => run(frame)); chain = p.catch(() => undefined); return p; } };
}

/** The browser loader: the runtime and the model from the dashboard (VAD_PREFIX), one thread (no cross-origin isolation here). */
async function loadSilero(): Promise<() => SpeechModel> {
  if (typeof WebAssembly !== "object") throw new Error("WebAssembly is not available in this browser");
  const url: string = VAD_PREFIX + VAD_FILES.ort; // a variable URL: the bundler leaves it alone, the browser fetches it at run time
  const ort = (await import(/* @vite-ignore */ url)) as typeof Ort;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: VAD_PREFIX + VAD_FILES.wasm };
  const res = await fetch(VAD_PREFIX + VAD_FILES.model);
  if (!res.ok) throw new Error(`the model could not be fetched (${res.status})`);
  const session = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()), { executionProviders: ["wasm"] });
  return () => sileroModel(ort, session);
}
