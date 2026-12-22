import { expect, test } from "bun:test";
import { voiceOf } from "../src/speech/speech.models.ts";
import { knownLanguages, knownVoice, sampleText } from "../src/speech/speech.voices.known.ts";

const GEMINI = "google/gemini-2.5-flash-tts";

test("Gemini: Kore is female and Firm, Puck male and Upbeat (any letter case)", () => {
  expect(knownVoice(GEMINI, "Kore")).toEqual({ name: "Kore", gender: "female", style: "Firm", from: "curated" });
  expect(knownVoice(GEMINI, "puck")).toMatchObject({ name: "Puck", gender: "male", style: "Upbeat" });
});

test("ElevenLabs: sarah is female; River is labelled neutral, so no gender", () => {
  expect(knownVoice("elevenlabs/eleven-flash-v2.5", "sarah")).toMatchObject({ name: "Sarah", gender: "female", from: "curated" });
  expect(knownVoice("elevenlabs/eleven-flash-v2.5", "river").gender).toBeNull();
});

test("Kokoro: af_heart is English and female, bm_george British English and male", () => {
  expect(knownVoice("hexgrad/kokoro-82m", "af_heart")).toEqual({ name: "Heart", gender: "female", lang: "en", from: "curated" });
  expect(knownVoice("hexgrad/kokoro-82m", "bm_george")).toMatchObject({ gender: "male", lang: "en" });
});

test("MAI-Voice-2.1: Grant is male and Harper female in every locale; other speakers and models stay unknown", () => {
  expect(voiceOf("id-ID-Grant:MAI-Voice-2.1-Flash", null, null, "microsoft/mai-voice-2.1-flash")).toMatchObject({ name: "Grant", gender: "male", lang: "id", from: "curated" });
  expect(voiceOf("cs-CZ-Harper:MAI-Voice-2.1", null, null, "microsoft/mai-voice-2.1")).toMatchObject({ name: "Harper", gender: "female", lang: "cs" });
  expect(knownVoice("microsoft/mai-voice-2.1-flash", "en-US-Nobody:MAI-Voice-2.1-Flash")).toEqual({});
  expect(knownVoice("microsoft/mai-voice-2-flash", "en-US-Grant:MAI-Voice-2-Flash")).toEqual({});
});

test("unknown voices and models stay unknown", () => {
  expect(knownVoice(GEMINI, "Nobody")).toEqual({});
  expect(knownVoice("deepgram/aura-2", "aura-2-thalia-en")).toEqual({});
  expect(knownVoice("hexgrad/kokoro-82m", "xx_nope")).toEqual({});
  expect(voiceOf("aura-2-thalia-en", null, null, "deepgram/aura-2")).toEqual({ id: "aura-2-thalia-en", label: "aura-2-thalia-en", gender: null, lang: null });
  expect(knownLanguages("deepgram/aura-2")).toBeNull();
});

test("family languages: Gemini 2.5 and ElevenLabs Flash v2.5 speak Indonesian", () => {
  expect(knownLanguages(GEMINI)).toContain("id");
  expect(knownLanguages(GEMINI)).toHaveLength(23);
  expect(knownLanguages("elevenlabs/eleven-flash-v2.5")).toHaveLength(32);
  expect(knownLanguages("google/gemini-3.8-flash-tts")).toBeNull();
});

test("id-ID-Harper is named Harper; curated facts fill in through voiceOf", () => {
  expect(voiceOf("id-ID-Harper:MAI-Voice-2.1-Flash", null, null, "microsoft/mai-voice-2.1-flash")).toMatchObject({ name: "Harper", lang: "id" });
  expect(voiceOf("Kore", null, null, GEMINI)).toEqual({ id: "Kore", label: "Kore", gender: "female", lang: null, name: "Kore", style: "Firm", from: "curated" });
  // A provider's gender wins over the table.
  expect(voiceOf("Kore", null, "male", GEMINI)).toMatchObject({ gender: "male", from: "provider", style: "Firm" });
});

test("sampleText: Indonesian, else English", () => {
  expect(sampleText("id")).toStartWith("Halo");
  expect(sampleText("fr")).toStartWith("Hi");
});
