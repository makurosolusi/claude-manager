import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { estimateReadUsd, REALTIME_MODEL, realtimeUsd, realtimeVoice } from "../src/speech/speech.openai.ts";
import { sameWords } from "../src/speech/speech.reader.check.ts";
import { createReader, type Reader, type ReaderDeps, ReaderError } from "../src/speech/speech.reader.ts";
import { median, READ_MAX_CHARS, TRIAL_SENTENCES } from "../src/speech/speech.reader.trial.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { until } from "./speech.live.fake.ts";
import { type FakeReader, fakeReader, READER_KEY, USAGE, USAGE_USD } from "./speech.reader.fake.ts";

// OpenAI's realtime model as a checked reader (T-962), against a local fake: what is sent, what is compared, what is paid.

let fake: FakeReader;
let rows: UsageRow[];
let reader: Reader;
let used: number;
const make = (over: Partial<ReaderDeps> = {}): Reader => (reader = createReader({
  base: fake.base, key: READER_KEY, voice: "marin", now: Date.now, write: async (r) => void rows.push(r),
  use: async () => ({ capUsd: 1, reached: used >= 1 }), ...over,
}));
beforeEach(() => { fake = fakeReader(); rows = []; used = 0; });
afterEach(() => { reader?.close(); fake.stop(); });
const failed = async (p: Promise<unknown>): Promise<ReaderError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ReaderError);
  return err as ReaderError;
};
const TEXT = "Tugas itu belum selesai, jangan push dulu.";

describe("sameWords", () => {
  test("case, punctuation and apostrophes don't matter; every word does", () => {
    expect(sameWords(TEXT, "tugas itu belum selesai jangan push dulu")).toBe(true);
    expect(sameWords("Don’t merge — it’s hati-hati!", "don't merge, it's hati hati")).toBe(true);
    for (const said of ["Tugas itu selesai, jangan push dulu.", "Tugas itu sudah selesai, jangan push dulu.", "Tugas itu belum selesai, push dulu.",
      `${TEXT} Ada lagi?`, "Itu tugas belum selesai, jangan push dulu.", ""]) expect(sameWords(TEXT, said)).toBe(false);
  });
  test("a lost sign, percent or currency is a difference; no words never match", () => {
    expect(sameWords("Turun -5 derajat", "Turun 5 derajat")).toBe(false);
    expect(sameWords("Naik 20%", "Naik 20")).toBe(false);
    expect(sameWords("Biaya $5", "Biaya 5")).toBe(false);
    expect(sameWords("3 tes gagal", "tiga tes gagal")).toBe(false);
    expect(sameWords("...", "")).toBe(false);
  });
});

describe("prices", () => {
  test("text, cached text and audio each at their own price; missing details never make it cheaper", () => {
    expect(realtimeUsd(USAGE)).toBeCloseTo(USAGE_USD, 12);
    expect(realtimeUsd({ input_tokens: 100, output_tokens: 70 })).toBeCloseTo((100 * 0.6 + 70 * 20) / 1e6, 12);
    expect([realtimeUsd(null), realtimeUsd({}), realtimeUsd({ input_tokens: -5, output_tokens: 1 })]).toEqual([null, null, null]);
  });
  test("the estimate is about $0.024 a minute of speech, and the voice is the saved one when Realtime has it", () => {
    expect(estimateReadUsd(15 * 60) / 0.024).toBeCloseTo(1, 1);
    expect([realtimeVoice("cedar"), realtimeVoice("nova"), realtimeVoice(undefined)]).toEqual(["cedar", "marin", "marin"]);
  });
});

describe("reading a sentence", () => {
  test("one checked WAV; only session.update and response.create are sent, with no audio in, history or tools", async () => {
    const r = await make().read(TEXT);
    expect(r).toMatchObject({ transcript: TEXT, same: true, fault: null, seconds: 1 });
    expect(r.usd).toBeCloseTo(USAGE_USD, 12);
    const wav = new DataView(r.audio.buffer);
    expect([new TextDecoder().decode(r.audio.slice(0, 4)), r.audio.length, wav.getUint32(24, true), wav.getUint32(40, true)]).toEqual(["RIFF", 44 + 48_000, 24_000, 48_000]);
    expect(fake.calls).toEqual([{ url: `/v1/realtime?model=${REALTIME_MODEL}`, auth: `Bearer ${READER_KEY}` }]);
    expect(fake.sent.map((e) => e.type)).toEqual(["session.update", "response.create"]);
    expect(fake.sent[0]!.session).toEqual({ type: "realtime", output_modalities: ["audio"], max_output_tokens: 1024, reasoning: { effort: "minimal" }, tools: [], tool_choice: "none",
      audio: { input: { turn_detection: null }, output: { format: { type: "audio/pcm", rate: 24_000 }, voice: "marin" } } });
    expect(fake.sent[1]!.response).toMatchObject({ conversation: "none", input: [], tool_choice: "none", output_modalities: ["audio"] });
    expect(fake.sent[1]!.response!.instructions).toContain(`<text>\n${TEXT}\n</text>`);
    expect(rows).toEqual([{ at: expect.any(String), id: "openai", role: "live", ok: true, chars: TEXT.length, usd: r.usd, ms: expect.any(Number), model: REALTIME_MODEL }]);
  });

  test("the second sentence uses the same line; an old line is replaced", async () => {
    make();
    await reader.read("Satu.");
    await reader.read("Dua.");
    expect(fake.calls).toHaveLength(1);
    let now = 0;
    make({ now: () => now });
    await reader.read("Satu.");
    now = 56 * 60_000;
    await reader.read("Dua.");
    expect(fake.calls).toHaveLength(3);
  });

  test("a changed, added or missing word, and audio too long for the text, come back as not the same", async () => {
    make();
    for (const say of [(t: string) => t.replace("belum", "sudah"), (t: string) => `${t} Oke?`, (t: string) => t.replace("belum ", "")]) {
      fake.say = say;
      expect(await reader.read(TEXT)).toMatchObject({ same: false, fault: "words", transcript: say(TEXT) });
    }
    fake.say = (t) => t;
    fake.seconds = 10;
    expect(await reader.read(TEXT)).toMatchObject({ same: false, fault: "long" });
    fake.seconds = 0;
    expect(await reader.read(TEXT)).toMatchObject({ same: false, fault: "silent" });
  });

  test("an answer cut short by the provider is not the same, even with the right words", async () => {
    fake.mode = { status: "incomplete" };
    expect(await make().read(TEXT)).toMatchObject({ same: false, fault: "cut" });
  });
});

describe("the cost and the cap", () => {
  test("the cap is checked before each sentence: the one running finishes, the next is refused and nothing is sent", async () => {
    make({ write: async (r) => { rows.push(r); used = 1; } });
    await reader.read(TEXT);
    const sent = fake.sent.length;
    expect(await failed(reader.read(TEXT))).toMatchObject({ code: "cap", message: "this month's limit for live voice ($1) is reached" });
    expect(fake.sent).toHaveLength(sent);
  });

  test("the line cut in the middle still writes a cost, from the audio that came", async () => {
    fake.mode = { after: "drop" };
    const err = await failed(make().read(TEXT));
    expect(err.code).toBe("provider");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.usd!).toBeGreaterThanOrEqual((10 * 20) / 1e6); // half a second heard = 10 audio tokens
    expect(err.usd).toBe(rows[0]!.usd!);
    fake.mode = {};
    expect((await reader.read(TEXT)).same).toBe(true); // a new line for the next one
  });

  test("cancel names the response, waits for the provider's own usage and writes it", async () => {
    fake.mode = { after: "hang" };
    const p = failed(make().read(TEXT));
    await until(() => fake.sent.length === 2, "a response asked for");
    await Bun.sleep(20);
    reader.cancel();
    expect((await p).code).toBe("cancelled");
    expect(fake.sent[2]).toEqual({ type: "response.cancel", response_id: "resp_1" });
    expect(rows.map((r) => r.usd)).toEqual([expect.closeTo(USAGE_USD, 12)]);
    fake.mode = {};
    expect((await reader.read(TEXT)).same).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });

  test("cancel while the line still opens: nothing is asked for and nothing is paid", async () => {
    fake.mode = { mute: true };
    const p = failed(make().read(TEXT));
    await until(() => fake.sent.length === 1, "the session set up");
    reader.cancel();
    expect((await p).code).toBe("cancelled");
    expect([fake.sent.length, rows.length]).toEqual([1, 0]);
  });

  test("too slow: cancelled, and paid from the audio that came when the provider never says more", async () => {
    fake.mode = { after: "hang", deaf: true };
    expect(await failed(make({ limits: { readMs: 60, settleMs: 60 } }).read(TEXT))).toMatchObject({ code: "slow" });
    expect(fake.sent.map((e) => e.type)).toEqual(["session.update", "response.create", "response.cancel"]);
    expect(rows).toHaveLength(1);
    await until(() => fake.open() === 0, "the line closed");
  });

  test("a cost that can't be written down stops the reader", async () => {
    expect(await failed(make({ write: async () => { throw new Error("disk full"); } }).read(TEXT))).toMatchObject({ code: "ledger" });
    await until(() => fake.open() === 0, "the line closed");
  });
});

describe("what goes wrong", () => {
  test("a refused key, no credit, a missing model and silence each say why, without the key, and cost nothing", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    const cases: [FakeReader["mode"], string, string][] = [
      [{ refuse: 401 }, "provider", "OpenAI could not be reached or refused the key"], [{ sessionError: "invalid_api_key" }, "provider", "OpenAI refused the key"],
      [{ sessionError: "model_not_found" }, "provider", "OpenAI does not offer this voice model to your key"], [{ error: "insufficient_quota" }, "provider", "the OpenAI account needs credit"],
      [{ mute: true }, "slow", "OpenAI did not answer in time"],
    ];
    for (const [mode, code, message] of cases) {
      fake.mode = mode;
      const err = await failed(make({ limits: { readyMs: 80 } }).read(TEXT));
      expect([err.code, err.message]).toEqual([code as never, message]);
    }
    expect(rows).toEqual([]);
    expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain(READER_KEY);
    warn.mockRestore(); error.mockRestore();
  });

  test("a response the provider failed is paid as it says, and says why", async () => {
    fake.mode = { status: "failed", code: "rate_limit_exceeded" };
    expect(await failed(make().read(TEXT))).toMatchObject({ code: "provider", message: "OpenAI is at its limit right now" });
    expect(rows).toHaveLength(1);
  });

  test("one sentence at a time; idle closes the line", async () => {
    make({ limits: { idleMs: 40 } });
    const first = reader.read(TEXT);
    expect((await failed(reader.read("Dua."))).code).toBe("busy");
    await first;
    await until(() => fake.open() === 0, "the idle line closed");
    expect((await reader.read("Tiga.")).same).toBe(true);
  });
});

test("the 20 test sentences: half in each language, short enough, no doubles, and the words that matter are in", () => {
  expect(TRIAL_SENTENCES.filter((s) => s.lang === "id")).toHaveLength(10);
  expect(new Set(TRIAL_SENTENCES.map((s) => s.text)).size).toBe(20);
  expect(TRIAL_SENTENCES.every((s) => s.text.length <= READ_MAX_CHARS)).toBe(true);
  const all = TRIAL_SENTENCES.map((s) => s.text.toLowerCase()).join(" ");
  for (const word of ["belum", "jangan", "tidak", "selesai", "disetujui", "not", "never", "approved", "done"]) expect(all).toMatch(new RegExp(`\\b${word}\\b`));
  expect(all).toMatch(/\d/);
  expect([median([]), median([3, 1, 2]), median([4, 1, 2, 3])]).toEqual([null, 2, 2.5]);
});
