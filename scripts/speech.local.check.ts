// bun scripts/speech.local.check.ts <folder> [language]
// Runs the real speech engine over a folder of recordings and prints words wrong, speed and memory. Each recording has
// its text beside it: 01.wav and 01.txt. The models are fetched into CLAUDE_MANAGER_HOME when they are not there.
// By hand only, never part of the tests.
import { readdirSync } from "node:fs";
import { join, parse } from "node:path";
import { engineState, LOCAL_BASE, speechFetch } from "../src/speech/local/local.run.ts";

const WORST_SHOWN = 3;
const [folder, language = "id"] = Bun.argv.slice(2);
if (!folder) throw new Error("usage: bun scripts/speech.local.check.ts <folder with clips and texts> [language]");

const words = (s: string) => s.toLowerCase().replace(/[-–]/g, " ").replace(/[^\p{L}\p{N} ]+/gu, "").split(/\s+/).filter(Boolean);

/** Words to change, add or drop to get from one list to the other. */
function wrongWords(want: string[], got: string[]): number {
  let row = got.map((_, i) => i + 1);
  row.unshift(0);
  want.forEach((w, i) => {
    const next = [i + 1];
    got.forEach((g, j) => next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (w === g ? 0 : 1))));
    row = next;
  });
  return row[got.length]!;
}

const memoryMb = (pid: number) => Number(Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)]).stdout.toString()) / 1024;

const names = readdirSync(folder);
const clips = names.filter((n) => !n.endsWith(".txt") && names.includes(`${parse(n).name}.txt`)).toSorted();
if (!clips.length) throw new Error(`${folder} holds no recording with a text of the same name beside it`);

const { decodeSound } = await import("../src/speech/local/local.decode.ts");
let said = 0, wrong = 0, seconds = 0, ms = 0, memory = 0;
const rows: { rate: number; line: string }[] = [];
for (const name of clips) {
  const bytes = await Bun.file(join(folder, name)).bytes();
  const form = new FormData();
  form.append("file", new Blob([bytes]), name);
  form.append("language", language);
  const began = performance.now();
  const res = await speechFetch(`${LOCAL_BASE}/audio/transcriptions`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`);
  const { text } = (await res.json()) as { text: string };
  const took = performance.now() - began;
  if (!said) console.log(`first answer, with the start of the engine: ${took.toFixed(0)} ms`);
  else {
    ms += took;
    seconds += (await decodeSound(bytes)).length / 16_000;
  }
  const want = words(await Bun.file(join(folder, `${parse(name).name}.txt`)).text());
  const bad = wrongWords(want, words(text));
  said += want.length;
  wrong += bad;
  const state = await engineState();
  if (state.running && process.platform !== "win32") memory = Math.max(memory, memoryMb(state.pid));
  rows.push({ rate: bad / Math.max(1, want.length), line: `${name}: ${bad} of ${want.length} wrong\n  said ${want.join(" ")}\n  got  ${words(text).join(" ")}` });
}
console.log(`${clips.length} clips, ${said} words, ${((100 * wrong) / said).toFixed(1)} % wrong`);
console.log(`${seconds.toFixed(0)} s of sound in ${(ms / 1000).toFixed(1)} s, ${((seconds * 1000) / ms).toFixed(1)} times real time (without the first)`);
console.log(`engine memory at most ${memory.toFixed(0)} MB`);
for (const r of rows.toSorted((a, b) => b.rate - a.rate).slice(0, WORST_SHOWN)) console.log(r.line);
