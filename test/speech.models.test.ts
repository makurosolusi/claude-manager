import { describe, expect, test } from "bun:test";
import { customAll, fromCustom, fromOpenRouter, LIST_CAPS, listOf, openRouterPrice, saidUses, voiceOf } from "../src/speech/speech.models.ts";
import { fromOpenAi } from "../src/speech/speech.openai.ts";
import { useCounts } from "../src/speech/speech.probe.ts";
import { FALLBACK_VOICES } from "../src/voice/voice.config.ts";

const fixture = (name: string): Promise<unknown> => Bun.file(`${import.meta.dir}/fixtures/speech/${name}.json`).json();
const [orSpeech, orPricedSpeech, orStt, orPricedStt, openai, custom] = await Promise.all(
  ["or.speech", "or.priced.speech", "or.stt", "or.priced.stt", "openai.models", "custom.models"].map(fixture),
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

describe("fromOpenAi", () => {
  const all = fromOpenAi(listOf(openai).map((m) => ({ id: m.id as string, uses: saidUses(m) })));
  const uses = (id: string) => all.find((m) => m.id === id)?.uses;
  test("the table says what each model does: several uses, dated snapshots, and unknown for an id it doesn't know", () => {
    expect(uses("gpt-transcribe")).toEqual(["listen", "live"]);
    expect(uses("gpt-4o-mini-tts-2025-12-15")).toEqual(["speak"]);
    expect(uses("gpt-realtime-whisper")).toEqual(["live"]);
    expect([uses("gpt-realtime-2.1-mini"), uses("gpt-live-1.2")]).toEqual([["realtime"], ["realtime"]]);
    expect([uses("gpt-audio-1.5"), uses("gpt-realtime-translate")]).toEqual([["other"], ["other"]]);
    expect(uses("one-of-a-kind-voice-9")).toEqual([]);
    expect(useCounts(all)).toEqual({ listen: 3, speak: 3, live: 3, realtime: 3, other: 2, unknown: 1 });
  });
  test("text, image and embedding models are not voice models", () => {
    for (const id of ["gpt-5.2", "text-embedding-3-large", "gpt-image-1"]) expect(uses(id)).toBeUndefined();
  });
  test("prices and voices come from the table; speaking covers Indonesian", () => {
    expect(all.find((m) => m.id === "gpt-transcribe")).toMatchObject({ provider: "openai", role: "listen", price: { usd: 0.27, unit: "audio-hour" } });
    const tts = all.find((m) => m.id === "tts-1")!;
    expect(tts).toMatchObject({ role: "speak", price: { usd: 15, unit: "mchar" }, format: "mp3" });
    expect(tts.languages).toContain("id");
    expect(tts.voices.map((v) => v.id)).toContain("nova");
  });
  test("what the list itself says wins over the table", () => {
    const said = (m: Record<string, unknown>) => fromOpenAi([{ id: m.id as string, uses: saidUses(m) }]);
    expect(said({ id: "house-voice", architecture: { output_modalities: ["speech"] } })[0]).toMatchObject({ role: "speak", uses: ["speak"] });
    expect(said({ id: "one-of-a-kind-voice-9", output_modalities: ["text"] })).toEqual([]);
  });
});

test("Custom is never guessed: a model the server says nothing about is unknown, whatever its name", () => {
  expect(useCounts(customAll(custom, null))).toEqual({ listen: 0, speak: 0, live: 0, realtime: 0, other: 0, unknown: 3 });
  const said = { data: [{ id: "whisper-small", output_modalities: ["transcription"] }, { id: "llm", output_modalities: ["text"] }, { id: "tts-x" }] };
  expect(customAll(said, { data: [{ id: "kokoro" }] }).map((m) => [m.id, m.uses])).toEqual([["kokoro", ["speak"]], ["whisper-small", ["listen"]], ["tts-x", []]]);
  expect(fromCustom("listen", custom, null, null)[0]).toMatchObject({ id: "whisper-small", uses: [] }); // still offered for listening, marked as not confirmed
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
