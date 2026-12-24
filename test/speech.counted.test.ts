import { afterAll, beforeAll, expect, test } from "bun:test";
import { startVoiceFor } from "../src/host/host.voice.ts";
import { COUNTED_USD_PER_MCHAR, speakChain, type SpeakDeps } from "../src/speech/speech.speak.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { appendUsage } from "../src/speech/speech.usage.ts";
import type { VoiceDeps, VoiceHost } from "../src/voice/voice.host.ts";
import { useTempHome } from "./test.home.ts";

// What a paid call of unknown price counts toward speech.monthlyCapUsd. The speech server is a fake: nothing is spoken.

useTempHome();
// Under test only localhost may be called; the paid cases need a remote address, and their fetch is a fake.
const nodeEnv = process.env.NODE_ENV;
beforeAll(() => void (process.env.NODE_ENV = "production"));
afterAll(() => void (process.env.NODE_ENV = nodeEnv));
const fakeFetch = (async () => new Response(new Uint8Array([0x49, 0x44, 0x33]))) as unknown as typeof fetch;

async function rowOf(baseUrl: string, over: Partial<SpeakDeps> = {}): Promise<UsageRow> {
  const rows: UsageRow[] = [];
  const chain = speakChain({ order: () => ["server"], key: async () => null, usage: (r) => void rows.push(r), ...over });
  await chain.speak({ baseUrl, model: "gpt-4o-mini-tts", voice: "nova", lang: "id", token: "k" }, "x".repeat(1000), { fetch: fakeFetch });
  return rows[0]!;
}

test("a paid Custom call keeps no cost and counts an upper bound; a keyless or local server counts nothing", async () => {
  expect(await rowOf("https://tts.example/v1")).toMatchObject({ usd: null, countedUsd: (1000 / 1_000_000) * COUNTED_USD_PER_MCHAR });
  for (const row of [await rowOf("https://tts.example/v1", { customOpen: () => true }), await rowOf("http://127.0.0.1:9/v1"), await rowOf("http://localhost:9/v1")]) {
    expect(row.usd).toBeNull();
    expect(row).not.toHaveProperty("countedUsd");
  }
});

test("a token-priced model counts the upper bound, a per-character price is its own cost", async () => {
  const via = (unit: "mchar" | "mtoken-audio") => rowOf("", {
    order: () => ["openai"], key: async () => "k", base: { openai: "https://api.example/v1" },
    pick: async () => ({ model: "gpt-4o-mini-tts", voice: "nova", price: { usd: 12, unit } }),
  });
  expect(await via("mtoken-audio")).toMatchObject({ usd: null, countedUsd: 0.03 });
  const priced = await via("mchar");
  expect(priced.usd).toBeCloseTo(0.012);
  expect(priced).not.toHaveProperty("countedUsd");
});

test("the host's monthly cap counts the counted amount", async () => {
  let deps: VoiceDeps | undefined;
  startVoiceFor({ list: () => [], telegram: () => undefined, sleeping: () => false, claudeBin: "claude", notice: () => {}, withdraw: () => {}, toBrowser: () => {}, log: () => {}, token: async () => null, start: (d) => ((deps = d), {} as VoiceHost) });
  const row: UsageRow = { at: new Date().toISOString(), id: "server", role: "speak", ok: true, usd: null };
  await appendUsage(row);
  expect(await deps!.monthCapReached!()).toBe(false);
  await appendUsage({ ...row, countedUsd: 10 }); // the default cap
  expect(await deps!.monthCapReached!()).toBe(true);
});
