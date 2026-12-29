// Speaks a text with the real Supertonic 3 voice and keeps the WAVs, to hear and measure it on a machine.
// Usage: bun scripts/speech.local.speak.ts <out folder> ["text"]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ensureFiles } from "../src/speech/local/local.files.ts";
import { createSpeaker, loadVoice } from "../src/speech/local/local.tts.ts";

const [out, text = "Sudah selesai. Saya sedang memasang perintah pemeriksaan tampilan yang baru."] = process.argv.slice(2);
if (!out) {
  console.error('Usage: bun scripts/speech.local.speak.ts <out folder> ["text"]');
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const since = (at: number) => `${((performance.now() - at) / 1000).toFixed(2)} s`;
const memory = () => `${Math.round(process.memoryUsage().rss / 1e6)} MB`;

const fetching = performance.now();
let total = 0;
const files = await ensureFiles("speak", { onProgress: (_, all) => (total = all) });
console.log(total ? `fetched up to ${Math.round(total / 1e6)} MB in ${since(fetching)}` : "files were already here");

let pieces = 0;
let began = () => {};
const speaker = createSpeaker({
  files: async () => files,
  load: async (found) => {
    const at = performance.now();
    const voice = await loadVoice(found);
    console.log(`voice loaded in ${since(at)}, memory ${memory()}`);
    return {
      say(...args) {
        pieces++;
        began();
        return voice.say(...args);
      },
      close: () => voice.close(),
    };
  },
});
const ask = (input: string, voice: string, signal?: AbortSignal) =>
  speaker.speak(new Request("http://127.0.0.1/v1/audio/speech", { method: "POST", body: JSON.stringify({ input, voice }), signal }));

for (const voice of ["F1", "M1"]) {
  const at = performance.now();
  pieces = 0;
  const res = await ask(text, voice);
  const wav = new Uint8Array(await res.arrayBuffer());
  const rate = new DataView(wav.buffer).getUint32(24, true);
  const path = join(out, `${voice}.wav`);
  await Bun.write(path, wav);
  console.log(`${path}: ${pieces} pieces, ${((wav.length - 44) / 2 / rate).toFixed(2)} s of sound at ${rate} Hz, made in ${since(at)}, memory ${memory()}`);
}

// A caller who hangs up during the first piece: how long the next one waits for the voice.
const gone = new AbortController();
const first = new Promise<void>((resolve) => (began = resolve));
const left = ask(text, "F1", gone.signal).then(
  () => console.log("the text was said before the hang-up"),
  (err) => gone.signal.aborted || Promise.reject(err),
);
await first;
await Bun.sleep(100);
let hungUp = 0;
const next = ask("Baik.", "F1");
began = () => console.log(`after a hang-up the next request starts in ${since(hungUp)}`);
hungUp = performance.now();
gone.abort();
await Promise.all([left, next]);
speaker.close();
