import { describe, expect, test } from "bun:test";
import { pickWhy } from "../src/speech/speech.why.ts";
import type { SpeechModel, SpeechVoice } from "../src/speech/speech.types.ts";

// T-915 G2: the plain reasons for the Automatic speaking pick.

const v = (id: string, name: string, lang: string | null): SpeechVoice => ({ id, label: name, name, gender: null, lang });
const model = (o: Partial<SpeechModel> & { id: string; provider: SpeechModel["provider"] }): SpeechModel => ({
  role: "speak", name: o.id, languages: null, voices: [], price: { usd: 15, unit: "mchar" }, source: "live", ...o,
});
const mai = model({ id: "mai", provider: "openrouter", voices: [v("id-ID-Harper", "Harper", "id"), v("en-US-Harper", "Harper", "en"), v("id-ID-Grant", "Grant", "id")] });
const dear = model({ id: "dear", provider: "openrouter", price: { usd: 30, unit: "mchar" }, voices: [v("x", "X", "id")] });

describe("pickWhy", () => {
  test("language, cheapest and one voice in many languages, at most three", () => {
    expect(pickWhy([mai, dear], { id: "openrouter", model: "mai", voice: "id-ID-Harper" }, "id", ["openrouter"])).toEqual([
      "speaks Indonesian", "cheapest with your keys", "same voice in 2 languages",
    ]);
  });

  test("not the cheapest and a one-language voice: only the language", () => {
    expect(pickWhy([mai, dear], { id: "openrouter", model: "dear", voice: "x" }, "id", ["openrouter"])).toEqual(["speaks Indonesian"]);
  });

  test("a provider with a free tier says so instead of a price rank", () => {
    const free = model({ id: "orpheus", provider: "groq", voices: [v("troy", "Troy", "en")] });
    expect(pickWhy([free, mai], { id: "groq", model: "orpheus", voice: "troy" }, "en", ["groq", "openrouter"])).toEqual(["speaks English", "free tier, no charge until its limit"]);
  });

  test("the owner's own server", () => {
    const own = model({ id: "own", provider: "server", price: null, voices: [v("a", "A", null)] });
    expect(pickWhy([own], { id: "server", model: "own", voice: "a" }, "id", ["server"])).toEqual(["your own speech server"]);
  });

  test("no pick, or a pick not in the list: nothing", () => {
    expect(pickWhy([mai], null, "id", ["openrouter"])).toEqual([]);
    expect(pickWhy([mai], { id: "openrouter", model: "gone" }, "id", ["openrouter"])).toEqual([]);
  });
});
