// bun scripts/speech.local.live.ts [--busy=<recording>] [--table [--no-warm]] <sound> [<sound> ...]
// Speaks each sound to this computer's own live words at the speed of speech, through the dashboard's relay and the real engine, and
// prints when the first words came, how often they were corrected and when the final text came. A sound is a recording or raw 16 kHz
// mono floats (.f32), in Indonesian. With --busy a recording is written down meanwhile. The listening files must be in CLAUDE_MANAGER_HOME.
// With --table each sound is timed from its end to its text, by sending and by live words, with no engine running and again right after.
// The engine is warmed when the sound begins, as the page does when the mic is pressed (--no-warm: it is not). This ends the engine
// of CLAUDE_MANAGER_HOME.
// By hand only, never part of the tests.
import { basename } from "node:path";
import type { Config } from "../src/config/config.store.ts";
import { createLiveSocket, SPEECH_LIVE_PATH } from "../src/server/speech.live.ts";
import { decodeSound } from "../src/speech/local/local.decode.ts";
import { engineState, LOCAL_BASE, speechFetch } from "../src/speech/local/local.run.ts";
import { LIVE_BYTES_PER_S, LIVE_RATE } from "../src/speech/speech.live.meter.ts";
import type { LiveServerFrame } from "../src/speech/speech.types.ts";

const ENGINE_RATE = 16_000;
const FRAME_MS = 40;
const FRAME_BYTES = (LIVE_BYTES_PER_S * FRAME_MS) / 1000;
/** Longer than anything the relay waits for. */
const GIVE_UP_MS = 30_000;
const TOKEN = crypto.randomUUID();

const args = Bun.argv.slice(2);
const busy = args.find((a) => a.startsWith("--busy="))?.slice("--busy=".length);
const sounds = args.filter((a) => !a.startsWith("--"));
if (!sounds.length) throw new Error("usage: bun scripts/speech.local.live.ts [--busy=<recording>] <sound> [<sound> ...]");

const samplesOf = async (path: string): Promise<Float32Array> => {
  const bytes = await Bun.file(path).bytes();
  return path.endsWith(".f32") ? new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) : decodeSound(bytes);
};
/** What the page sends: 24 kHz, 16-bit. */
function pcmOf(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Int16Array(Math.floor((samples.length * LIVE_RATE) / ENGINE_RATE));
  for (let i = 0; i < out.length; i++) {
    const at = (i * ENGINE_RATE) / LIVE_RATE;
    const k = Math.floor(at);
    const v = samples[k]! + ((samples[k + 1] ?? samples[k]!) - samples[k]!) * (at - k);
    out[i] = Math.round(Math.max(-1, Math.min(1, v)) * 32_767);
  }
  return new Uint8Array(out.buffer);
}

const probe = Bun.serve({ port: 0, fetch: () => new Response() }); // the relay checks the page's port
const port = probe.port!;
await probe.stop(true);
const relay = createLiveSocket({ token: TOKEN, readOnly: false }, port, {
  config: async () => ({ ownerLanguage: "id" }) as unknown as Config, rows: async () => [], usage: async () => {},
  key: async () => { throw new Error("a provider's key was asked for"); },
});
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: (req, srv) => relay.upgrade(req, srv as never), websocket: relay.websocket });

interface Result { name: string; seconds: number; ready: number; first: number | null; corrections: number; final: number; text: string }

async function speak(path: string): Promise<Result> {
  const pcm = pcmOf(await samplesOf(path));
  const began = performance.now();
  let ready = 0, started = 0, corrections = 0, committed = 0;
  let first: number | null = null;
  let last = "";
  const { promise, resolve, reject } = Promise.withResolvers<Result>();
  const ws = new WebSocket(`ws://127.0.0.1:${port}${SPEECH_LIVE_PATH}`, { headers: { Origin: `http://127.0.0.1:${port}` } } as unknown as string[]);
  async function send(): Promise<void> {
    started = performance.now();
    for (let at = 0, n = 0; at < pcm.length; at += FRAME_BYTES, n++) {
      await Bun.sleep(Math.max(0, started + n * FRAME_MS - performance.now()));
      ws.send(pcm.slice(at, at + FRAME_BYTES));
    }
    committed = performance.now();
    ws.send(JSON.stringify({ type: "commit" }));
    setTimeout(() => reject(new Error(`${basename(path)}: no final text`)), GIVE_UP_MS).unref();
  }
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: TOKEN }));
  ws.onclose = () => reject(new Error(`${basename(path)}: the relay closed the line`));
  ws.onmessage = (e) => {
    const f = JSON.parse(String(e.data)) as LiveServerFrame;
    if (f.type === "ready") {
      if (f.by !== "local") return reject(new Error(`written by ${f.by}, not by this computer`));
      ready = performance.now() - began;
      send().catch(reject);
    } else if (f.type === "words") {
      if (f.text) first ??= performance.now() - started;
      if (!f.text.startsWith(last)) corrections++;
      last = f.text;
    } else if (f.type === "final") {
      resolve({ name: basename(path), seconds: pcm.length / LIVE_BYTES_PER_S, ready, first, corrections, final: performance.now() - committed, text: f.text });
    } else if (f.type === "end") reject(new Error(`${basename(path)}: ${f.code}, ${f.why}`));
  };
  try {
    return await promise;
  } finally {
    ws.close();
  }
}

async function writeDown(path: string): Promise<number> {
  const form = new FormData();
  form.append("file", Bun.file(path), basename(path));
  form.append("language", "id");
  const began = performance.now();
  const res = await speechFetch(`${LOCAL_BASE}/audio/transcriptions`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  await res.arrayBuffer();
  return performance.now() - began;
}

/** The engine ended, so that the next call starts one. */
async function stopEngine(): Promise<void> {
  const state = await engineState();
  if (!state.running) return;
  process.kill(state.pid, "SIGTERM");
  while ((await engineState()).running) await Bun.sleep(20);
}

/** What the page does when the mic is pressed; nobody waits for it. */
function press(): void {
  if (args.includes("--no-warm")) return;
  speechFetch(`${LOCAL_BASE}/warm`, { method: "POST", body: JSON.stringify({ language: "id" }) })
    .then((res) => { if (!res.ok) console.error(`warm: ${res.status}`); }, (err: Error) => console.error(`warm: ${err.message}`));
}

async function table(): Promise<void> {
  const sending = async (path: string, seconds: number) => {
    press();
    await Bun.sleep(seconds * 1000); // spoken first, sent after
    return writeDown(path);
  };
  const living = async (path: string) => {
    press();
    return (await speak(path)).final;
  };
  console.log("last sound to text | sent, cold | sent, warm | live, cold | live, warm");
  for (const path of sounds) {
    const seconds = (await samplesOf(path)).length / ENGINE_RATE;
    const times: string[] = [];
    for (const way of [sending, living]) {
      await stopEngine();
      times.push(s(await way(path, seconds)), s(await way(path, seconds)));
    }
    console.log(`${basename(path)}, ${seconds.toFixed(1)} s | ${times.join(" | ")}`);
  }
  await stopEngine();
}

const s = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
if (args.includes("--table")) {
  await table();
  await server.stop(true);
  process.exit(0);
}
const alone = busy ? await writeDown(busy) : 0;
const beside = busy ? writeDown(busy) : null;
const results: Result[] = [];
for (const path of sounds) {
  const r = await speak(path);
  results.push(r);
  console.log(`${r.name}: ${r.seconds.toFixed(1)} s of sound, ready after ${s(r.ready)}, first words after ${r.first === null ? "never" : s(r.first)}, ${r.corrections} corrections, final ${s(r.final)} after the end\n  ${r.text}`);
}
const mean = (of: (r: Result) => number) => s(results.reduce((n, r) => n + of(r), 0) / results.length);
console.log(`${results.length} sounds: first words after ${mean((r) => r.first ?? NaN)} (mean), final after ${mean((r) => r.final)} (mean), ${s(Math.max(...results.map((r) => r.final)))} (worst)`);
if (beside) console.log(`the other recording: ${s(alone)} alone, ${s(await beside)} meanwhile`);
await server.stop(true);
