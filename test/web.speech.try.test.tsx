import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { heardLine, SILENCE, tooLong, TryListen, TrySpeak, tryError } from "../src/web/components/speech.try.tsx";
import type { SpeechModel } from "../src/web/lib/speech.models.client.ts";

const name = (id: string) => ({ openai: "OpenAI", openrouter: "OpenRouter", server: "Custom" })[id] ?? id;
const TURBO: SpeechModel = { id: "whisper-large-v3-turbo", provider: "openai", role: "listen", name: "Whisper Large v3 Turbo", languages: null, voices: [], price: { usd: 0.04, unit: "audio-hour", minSeconds: 10, freeTier: true }, source: "builtin" };
const W1: SpeechModel = { ...TURBO, id: "openai/whisper-1", provider: "openrouter", name: "Whisper 1", price: { usd: 0.36, unit: "audio-hour" }, source: "live" };
const ORPHEUS: SpeechModel = { id: "canopylabs/orpheus-v1-english", provider: "openai", role: "speak", name: "Orpheus English", languages: ["en"], voices: [{ id: "autumn", label: "Autumn", gender: "female", lang: "en" }], price: { usd: 22, unit: "mchar" }, source: "builtin", maxChars: 200 };

describe("Try it", () => {
  test("listening: Record 5 seconds and Upload a clip, full width and 44 px on phones; off without a model or when read-only", () => {
    const html = renderToStaticMarkup(createElement(TryListen, { target: TURBO, models: [TURBO, W1], name, disabled: false }));
    expect(html).toContain('data-spot="speech-try-listen"');
    expect(html).toContain("Try it<span");
    expect(html).toContain(" with Whisper Large v3 Turbo");
    for (const t of ["Record 5 seconds", "Upload a clip"]) expect(html).toMatch(new RegExp(`<button(?![^>]*disabled="")[^>]*class="[^"]*max-sm:min-h-11 max-sm:w-full[^"]*"[^>]*>.*?${t}</button>`));
    expect(html).toContain('accept="audio/*"');
    expect(html).not.toContain("Same clip with"); // no clip yet
    const off = renderToStaticMarkup(createElement(TryListen, { target: TURBO, models: [TURBO], name, disabled: true }));
    expect(off).not.toMatch(/<button(?![^>]*disabled="")/);
  });

  test("a transcript card says who heard it, the model, how long and the cost in words", () => {
    expect(heardLine({ text: "Halo", id: "openai", model: TURBO.id, ms: 600, seconds: 5, usd: 0.0001 }, name, [TURBO, W1])).toBe("OpenAI · Whisper Large v3 Turbo · 0.6 s · $0.0001");
    expect(heardLine({ text: "Halo", id: "openai", model: TURBO.id, ms: 600, seconds: 5, usd: null }, name, [TURBO])).toBe("OpenAI · Whisper Large v3 Turbo · 0.6 s · free tier");
    expect(heardLine({ text: "Halo", id: "openrouter", model: W1.id, ms: 1400, seconds: 5, usd: null }, name, [W1])).toBe("OpenRouter · Whisper 1 · 1.4 s · cost not reported");
  });

  test("errors read in the plan's words: silence is friendlier, the server's own sentence otherwise", () => {
    expect(tryError("Didn't catch any words.", "silence")).toBe(SILENCE);
    expect(SILENCE).toBe("Didn't catch any words. Try again a bit closer.");
    expect(tryError("OpenAI refused the key. Replace it in Providers.", "refused")).toBe("OpenAI refused the key. Replace it in Providers.");
    expect(tryError("One try at a time.")).toBe("One try at a time.");
  });

  test("speaking: the sentence defaults to the owner's language, Speak it is 44 px on phones; too long says the model's limit", () => {
    const id = renderToStaticMarkup(createElement(TrySpeak, { target: ORPHEUS, voice: "autumn", lang: "id", name, disabled: false }));
    expect(id).toContain('data-spot="speech-try-speak"');
    expect(id).toContain("Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.");
    expect(id).toMatch(/<button(?![^>]*disabled="")[^>]*class="[^"]*max-sm:min-h-11[^"]*"[^>]*>.*?Speak it<\/button>/);
    expect(id).toContain(" with Orpheus English · Autumn");
    expect(id).not.toContain("Play again"); // nothing spoken yet
    const en = renderToStaticMarkup(createElement(TrySpeak, { target: ORPHEUS, voice: "autumn", lang: "en", name, disabled: false }));
    expect(en).toContain("Hi, this is your manager. Your task is done and ready to check.");
    expect(tooLong(ORPHEUS, "x".repeat(201))).toBe("Orpheus English speaks at most 200 characters at a time.");
    expect(tooLong(ORPHEUS, "x".repeat(200))).toBeNull();
    expect(tooLong({ ...ORPHEUS, maxChars: undefined }, "x".repeat(301))).toBe("Orpheus English speaks at most 300 characters at a time.");
    const noVoice = renderToStaticMarkup(createElement(TrySpeak, { target: ORPHEUS, voice: null, lang: "en", name, disabled: false }));
    expect(noVoice).toContain("Pick a voice first.");
    expect(noVoice).toMatch(/<button[^>]*disabled=""[^>]*>.*?Speak it<\/button>/);
  });
});
