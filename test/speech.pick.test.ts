import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { fromGroq, fromOpenRouter } from "../src/speech/speech.models.ts";
import { pickFor, priceUsd, recommend, voiceFor } from "../src/speech/speech.pick.ts";
import type { SpeechModel } from "../src/speech/speech.types.ts";

const fixture = (name: string): Promise<unknown> => Bun.file(`${import.meta.dir}/fixtures/speech/${name}.json`).json();
const [orSpeech, orPricedSpeech, orStt, orPricedStt, groq] = await Promise.all(["or.speech", "or.priced.speech", "or.stt", "or.priced.stt", "groq.models"].map(fixture));
const speak = [...fromOpenRouter("speak", orSpeech, orPricedSpeech), ...fromGroq("speak", groq)];
const listen = [...fromOpenRouter("listen", orStt, orPricedStt), ...fromGroq("listen", groq)];
const custom: SpeechModel = { id: "supertonic", provider: "server", role: "speak", name: "supertonic", languages: null, voices: [{ id: "F1", label: "Female 1", gender: "female", lang: null }], price: null, source: "live" };
const cfg = (speech: unknown, voice: unknown = undefined) => ({ speech, voice }) as unknown as Config;

describe("recommend", () => {
  test("speaking Indonesian: Groq Orpheus is never picked; the cheapest with an Indonesian voice wins", () => {
    expect(recommend(speak, "speak", "id", ["groq"])).toBeNull();
    const r = recommend(speak, "speak", "id", ["groq", "openrouter"])!;
    expect(r).toMatchObject({ id: "openrouter", model: "microsoft/mai-voice-2.1-flash" });
    expect(r.voice).toMatch(/^id-ID-/);
  });
  test("T-915 lock: curated voice data leaves the automatic picks as they were", () => {
    // Gemini and ElevenLabs now fit Indonesian, but MAI Flash stays the pick ($15 per 1M characters, the cheapest).
    expect(recommend(speak, "speak", "id", ["groq", "openrouter"])).toEqual({ id: "openrouter", model: "microsoft/mai-voice-2.1-flash", voice: "id-ID-Grant:MAI-Voice-2.1-Flash" });
    // English: Groq's free tier first, else MAI Flash (Kokoro's curated English tag is not applied; see voiceOf).
    expect(recommend(speak, "speak", "en", ["groq", "openrouter"])).toEqual({ id: "groq", model: "canopylabs/orpheus-v1-english", voice: "autumn" });
    expect(recommend(speak, "speak", "en", ["openrouter"])).toEqual({ id: "openrouter", model: "microsoft/mai-voice-2.1-flash", voice: "en-US-Grant:MAI-Voice-2.1-Flash" });
  });
  test("speaking English with Groq only: Orpheus", () => {
    expect(recommend(speak, "speak", "en", ["groq"])).toMatchObject({ id: "groq", model: "canopylabs/orpheus-v1-english" });
  });
  test(":free ids are never picked", () => {
    const free: SpeechModel = { ...speak.find((m) => m.id === "microsoft/mai-voice-2.1-flash")!, id: "microsoft/mai-voice-2.1-flash:free", price: { usd: 0, unit: "mchar", freeTier: true } };
    expect(recommend([free, ...speak], "speak", "id", ["openrouter"])!.model).toBe("microsoft/mai-voice-2.1-flash");
  });
  test("Custom comes first, even unpriced", () => {
    expect(recommend([...speak, custom], "speak", "id", ["openrouter", "server"])).toEqual({ id: "server", model: "supertonic", voice: "F1" });
  });
  test("listening: the cheapest per hour wins (token-priced and unpriced sort last)", () => {
    expect(recommend(listen, "listen", "id", ["groq"])).toEqual({ id: "groq", model: "whisper-large-v3-turbo" });
    expect(recommend(listen, "listen", "id", ["openrouter"])).toEqual({ id: "openrouter", model: "openai/whisper-large-v3-turbo" });
  });
  test("a free tier (Groq) comes before a cheaper paid provider, as the automatic order runs it", () => {
    expect(recommend(listen, "listen", "id", ["groq", "openrouter"])).toEqual({ id: "groq", model: "whisper-large-v3-turbo" });
  });
});

describe("pickFor", () => {
  test("an explicit model and voice win", () => {
    const c = cfg({ models: { speak: { openrouter: "microsoft/mai-voice-2.1" } }, voices: { openrouter: "id-ID-Grant:MAI-Voice-2.1" } });
    expect(pickFor(c, "openrouter", "speak", "id", speak)).toMatchObject({ model: "microsoft/mai-voice-2.1", voice: "id-ID-Grant:MAI-Voice-2.1", price: { usd: 22, unit: "mchar" }, format: "mp3" });
  });
  test("with the list down an explicit choice is trusted as is; otherwise the catalog's listening model", () => {
    expect(pickFor(cfg({ models: { listen: { groq: "whisper-large-v3" } } }), "groq", "listen", "id", null)).toMatchObject({ model: "whisper-large-v3", price: null });
    expect(pickFor(cfg(undefined), "groq", "listen", "id", null)).toMatchObject({ model: "whisper-large-v3-turbo" });
    expect(pickFor(cfg(undefined), "openrouter", "speak", "id", null)).toBeNull();
  });
  test("automatic: recommend within the provider; Groq has no Indonesian voice; Custom listening needs a model", () => {
    expect(pickFor(cfg(undefined), "openrouter", "speak", "id", speak)!.model).toBe("microsoft/mai-voice-2.1-flash");
    expect(pickFor(cfg(undefined), "groq", "speak", "id", speak)).toBeNull();
    expect(pickFor(cfg(undefined), "groq", "speak", "en", speak)).toMatchObject({ model: "canopylabs/orpheus-v1-english", format: "wav", maxChars: 200 });
    expect(pickFor(cfg(undefined), "server", "listen", "id", null)).toBeNull();
  });
});

test("priceUsd: per hour bills at least minSeconds, per 1M characters by length, tokens unknown", () => {
  expect(priceUsd({ usd: 0.04, unit: "audio-hour", minSeconds: 10 }, { seconds: 3 })).toBeCloseTo((10 / 3600) * 0.04);
  expect(priceUsd({ usd: 15, unit: "mchar" }, { chars: 1000 })).toBeCloseTo(0.015);
  expect(priceUsd({ usd: 10, unit: "mtoken-audio" }, { chars: 1000 })).toBeNull();
  expect(priceUsd(null, { seconds: 3 })).toBeNull();
});

test("voiceFor: a preferred voice the model has, else one tagged with the language", () => {
  const mai = speak.find((m) => m.id === "microsoft/mai-voice-2.1-flash")!;
  expect(voiceFor(mai, "id", "id-ID-Grant:MAI-Voice-2.1-Flash")!.id).toBe("id-ID-Grant:MAI-Voice-2.1-Flash");
  expect(voiceFor(mai, "id", "nope")!.lang).toBe("id");
  // T-915: ElevenLabs Flash v2.5 speaks Indonesian (curated languages), so its untagged voices now count.
  expect(voiceFor(speak.find((m) => m.id === "elevenlabs/eleven-flash-v2.5")!, "id")!.id).toBe("george");
  expect(voiceFor(speak.find((m) => m.id === "deepgram/aura-2")!, "id")).toBeNull();
});

test("T-836: the automatic voice is the same speaker whichever language a reply is detected in", () => {
  // Before: Indonesian replies spoke as id-ID-Grant (male) and English-detected ones as en-AU-Isla (female).
  const persona = (id: string) => id.split(":")[0]!.split("-").pop();
  for (const model of ["microsoft/mai-voice-2.1-flash", "microsoft/mai-voice-2.1"]) {
    const id = pickFor(cfg({}), "openrouter", "speak", "id", speak.filter((m) => m.id === model))!.voice!;
    const en = pickFor(cfg({}), "openrouter", "speak", "en", speak.filter((m) => m.id === model))!.voice!;
    expect(id).toMatch(/^id-ID-/);
    expect(en).toMatch(/^en-/);
    expect(persona(en)).toBe(persona(id)!);
  }
  expect(recommend(speak, "speak", "en", ["openrouter"])!.voice!.split(":")[0]).toBe("en-US-Grant");
  // A model whose speakers don't repeat across languages keeps its first tagged voice.
  const single: SpeechModel = { ...custom, provider: "openrouter", languages: ["en"], voices: [{ id: "en-US-B", label: "B", gender: null, lang: "en" }, { id: "en-US-A", label: "A", gender: null, lang: "en" }] };
  expect(voiceFor(single, "en")!.id).toBe("en-US-B");
});
