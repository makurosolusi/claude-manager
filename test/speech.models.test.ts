import { describe, expect, test } from "bun:test";
import { fromCustom, fromGroq, fromOpenRouter, LIST_CAPS, openRouterPrice, voiceOf } from "../src/speech/speech.models.ts";
import { FALLBACK_VOICES } from "../src/voice/voice.config.ts";

const fixture = (name: string): Promise<unknown> => Bun.file(`${import.meta.dir}/fixtures/speech/${name}.json`).json();
const [orSpeech, orPricedSpeech, orStt, orPricedStt, groq, custom] = await Promise.all(
  ["or.speech", "or.priced.speech", "or.stt", "or.priced.stt", "groq.models", "custom.models"].map(fixture),
);

describe("fromOpenRouter (real fixtures)", () => {
  const speak = fromOpenRouter("speak", orSpeech, orPricedSpeech);
  const listen = fromOpenRouter("listen", orStt, orPricedStt);

  test("MAI Flash is $15 per 1M characters, mp3, with Indonesian voices labelled by name and language", () => {
    const mai = speak.find((m) => m.id === "microsoft/mai-voice-2.1-flash")!;
    expect(mai).toMatchObject({ provider: "openrouter", role: "speak", name: "MAI-Voice-2.1-Flash", price: { usd: 15, unit: "mchar" }, format: "mp3", source: "live" });
    expect(mai.voices).toHaveLength(97);
    expect(mai.languages).toContain("id");
    expect(mai.voices.filter((v) => v.lang === "id").map((v) => v.label)).toContain("Harper · Indonesian (ID)");
  });

  test("Whisper-1 is $0.36 per hour ($0.0001 per second); token-priced or implausible listening prices read as not listed", () => {
    expect(listen.find((m) => m.id === "openai/whisper-1")!.price).toEqual({ usd: 0.36, unit: "audio-hour" });
    expect(listen.find((m) => m.id === "openai/gpt-4o-transcribe")!.price).toBeNull();
    expect(listen.find((m) => m.id === "microsoft/mai-transcribe-2")!.price).toBeNull();
    expect(listen.every((m) => m.languages === null && m.voices.length === 0)).toBe(true);
  });

  test("an audio-token price is per 1M audio tokens; pcm-only models are left out; :free is marked", () => {
    expect(speak.find((m) => m.id === "google/gemini-2.5-flash-tts")).toMatchObject({ price: { usd: 10, unit: "mtoken-audio" }, format: "wav" });
    expect(speak.find((m) => m.id === "heygen/heygen-voice-1")).toBeUndefined();
    expect(speak.find((m) => m.id === "fish-audio/s3-pro:free")!.price).toEqual({ usd: 0, unit: "mchar", freeTier: true });
  });

  test("curated metadata: Gemini's 30 voices fit Indonesian with gender and style; Kokoro gets no language tag", () => {
    const gemini = speak.find((m) => m.id === "google/gemini-2.5-flash-tts")!;
    expect(gemini.languages).toContain("id");
    expect(gemini.voices).toHaveLength(30);
    expect(gemini.voices.every((v) => v.gender !== null && v.style && v.lang === null)).toBe(true);
    expect(speak.find((m) => m.id === "elevenlabs/eleven-flash-v2.5")!.voices.find((v) => v.id === "sarah")).toMatchObject({ gender: "female", name: "Sarah" });
    const kokoro = speak.find((m) => m.id === "hexgrad/kokoro-82m")!;
    expect(kokoro.languages).toBeNull();
    expect(kokoro.voices.find((v) => v.id === "af_heart")).toMatchObject({ gender: "female", name: "Heart", lang: null });
  });

  test("a `languages` list on the model or an endpoint wins over the curated list", () => {
    const entry = (extra: object) => ({ data: [{ id: "google/gemini-2.5-flash-tts", output_modalities: [{ supported_parameters: { voice: { values: ["Kore"] } } }], ...extra }] });
    expect(fromOpenRouter("speak", entry({ languages: ["en-US", "fr-FR", "en-GB"] }), null)[0]!.languages).toEqual(["en", "fr"]);
    expect(fromOpenRouter("speak", entry({ endpoints: [{ languages: ["ja-JP"] }] }), null)[0]!.languages).toEqual(["ja"]);
  });

  test("unreadable pricing is null, never a guess", () => {
    expect(openRouterPrice({ prompt: "abc", completion: "0" }, "speak", "x")).toBeNull();
    expect(openRouterPrice(undefined, "listen", "x")).toBeNull();
  });

  test("caps: at most 300 models, 400 voices, ids of at most 128 characters", () => {
    const voices = Array.from({ length: 500 }, (_, i) => `v${i}`);
    const big = { data: Array.from({ length: 400 }, (_, i) => ({ id: `p/m${i}`, output_modalities: [{ type: "speech", supported_parameters: { voice: { values: voices } } }] })).concat([{ id: "x".repeat(129), output_modalities: [] }]) };
    const out = fromOpenRouter("speak", big, null);
    expect(out).toHaveLength(LIST_CAPS.models);
    expect(out[0]!.voices).toHaveLength(LIST_CAPS.voices);
    expect(out.some((m) => m.id.length > 128)).toBe(false);
  });
});

describe("fromGroq", () => {
  test("turbo is $0.04 per hour, billed at least 10 s; Orpheus speaks English in wav, 200 characters at a time", () => {
    expect(fromGroq("listen", groq).map((m) => [m.id, m.price])).toEqual([
      ["whisper-large-v3-turbo", { usd: 0.04, unit: "audio-hour", minSeconds: 10, freeTier: true }],
      ["whisper-large-v3", { usd: 0.111, unit: "audio-hour", minSeconds: 10, freeTier: true }],
    ]);
    const orpheus = fromGroq("speak", groq).find((m) => m.id === "canopylabs/orpheus-v1-english")!;
    expect(orpheus).toMatchObject({ format: "wav", maxChars: 200, languages: ["en"], price: { usd: 22, unit: "mchar" } });
    expect(orpheus.voices.map((v) => [v.id, v.gender, v.lang])).toContainEqual(["troy", "male", "en"]);
  });
  test("chat models are not listed; with no list the built-in table is used", () => {
    expect(fromGroq("speak", groq).map((m) => m.id)).toEqual(["canopylabs/orpheus-v1-english", "canopylabs/orpheus-arabic-saudi"]);
    expect(fromGroq("listen", null).every((m) => m.source === "builtin")).toBe(true);
  });
});

describe("fromCustom", () => {
  const fallback = FALLBACK_VOICES.map((id) => ({ id, gender: null }));
  test("ids decide the role; the built-in F1..M5 voices mark the model builtin", () => {
    expect(fromCustom("listen", custom, null, null).map((m) => m.id)).toEqual(["whisper-small"]);
    const [tts] = fromCustom("speak", custom, null, fallback);
    expect(tts).toMatchObject({ id: "supertonic", provider: "server", source: "builtin", price: null });
    expect(tts!.voices[0]).toEqual({ id: "F1", label: "Female 1", gender: "female", lang: null });
  });
  test("voices from /audio/speech/models win, with their language", () => {
    const [tts] = fromCustom("speak", custom, { data: [{ id: "supertonic", voices: [{ id: "Gadis", language: "id-ID", gender: "female" }] }] }, fallback);
    expect(tts).toMatchObject({ source: "live", languages: ["id"], voices: [{ id: "Gadis", gender: "female", lang: "id" }] });
  });
});

test("voiceOf labels", () => {
  expect(voiceOf("en-US-Harper:MAI-Voice-2.1-Flash", null, null)).toEqual({ id: "en-US-Harper:MAI-Voice-2.1-Flash", label: "Harper · English (US)", gender: null, lang: "en", name: "Harper" });
  expect(voiceOf("M2", null, null)).toMatchObject({ label: "Male 2", gender: "male" });
  expect(voiceOf("livelybreezy-female", null, null).gender).toBe("female");
});
