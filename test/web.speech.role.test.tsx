import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chosenModel, fitsLang, monthLine, RoleView, usingWords, voiceOfModel } from "../src/web/components/speech.role.tsx";
import { FIND_OVER, VoicePicker, voiceFacts } from "../src/web/components/speech.voices.tsx";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import type { ModelsAnswer, SpeechModel } from "../src/web/lib/speech.models.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name">): ProviderView =>
  ({ can: ["listen", "speak"], listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const VIEW: SpeechView = {
  providers: [p({ id: "openrouter", name: "OpenRouter" }), p({ id: "groq", name: "Groq", keySaved: true, status: "ready", free: true }), p({ id: "server", name: "Custom" })],
  listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0.04,
  choice: { listen: { primary: null, models: {}, voices: {} }, speak: { primary: null, models: {}, voices: {} } },
  custom: { baseUrl: "", addressProblem: null, open: false },
  monthByRole: { listen: { usd: 0.03, seconds: 2520 }, speak: { usd: 0.01, chars: 3100 } },
};
const m = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel =>
  ({ role: "listen", languages: null, voices: [], price: null, source: "live", ...over });
const TURBO = m({ id: "whisper-large-v3-turbo", provider: "groq", name: "Whisper Large v3 Turbo", price: { usd: 0.04, unit: "audio-hour", minSeconds: 10 }, source: "builtin" });
const LARGE = m({ id: "whisper-large-v3", provider: "groq", name: "Whisper Large v3", price: { usd: 0.111, unit: "audio-hour", minSeconds: 10 }, source: "builtin" });
const W1 = m({ id: "openai/whisper-1", provider: "openrouter", name: "Whisper 1", price: { usd: 0.36, unit: "audio-hour" } });
const ok = (id: "groq" | "openrouter" | "server") => ({ id, state: "ok" as const, fetchedAt: new Date(NOW - 3_600_000).toISOString() });
const LISTEN: ModelsAnswer = {
  role: "listen", lang: "id", models: [TURBO, LARGE, W1], providers: [ok("openrouter"), ok("groq"), { id: "server", state: "no-address", fetchedAt: null }],
  recommended: { id: "groq", model: TURBO.id }, using: { id: "groq", model: TURBO.id }, then: ["openrouter"],
};
const v = (id: string, label: string, gender: "female" | "male" | null, lang: string | null) => ({ id, label, gender, lang });
const MAI = m({ id: "microsoft/mai-voice-2.1-flash", provider: "openrouter", role: "speak", name: "MAI Voice 2.1 Flash", languages: ["id", "en"], price: { usd: 15, unit: "mchar" },
  voices: [v("id-Gadis", "Gadis", "female", "id"), v("id-Ardi", "Ardi", "male", "id"), v("en-US-Harper", "Harper", "female", "en")] });
const ORPHEUS = m({ id: "canopylabs/orpheus-v1-english", provider: "groq", role: "speak", name: "Orpheus English", languages: ["en"], price: { usd: 22, unit: "mchar" }, maxChars: 200, format: "wav",
  voices: [v("autumn", "Autumn", "female", "en")] });
const FREE = m({ id: "some/tts:free", provider: "openrouter", role: "speak", name: "Some TTS (free)", languages: ["id"], price: { usd: 0, unit: "mchar" }, voices: [v("x", "X", null, "id")] });
const SPEAK: ModelsAnswer = {
  role: "speak", lang: "id", models: [MAI, FREE, ORPHEUS], providers: [ok("openrouter"), ok("groq"), { id: "server", state: "ok", fetchedAt: null }],
  recommended: { id: "openrouter", model: MAI.id, voice: "id-Gadis" }, using: null, then: [],
};
const run = async () => {};
const render = (role: "listen" | "speak", data: ModelsAnswer | undefined, over: { view?: SpeechView; write?: boolean; error?: Error; loading?: boolean } = {}) =>
  renderToStaticMarkup(createElement(RoleView, { role, view: over.view ?? VIEW, write: over.write ?? true, now: NOW, onChoice: run, onRefresh: () => {},
    models: { data, error: over.error, loading: over.loading ?? false } }));

describe("Listening and Speaking", () => {
  test("the Using line, the fallback line, the month and four provider choices that are 44 px on phones", () => {
    const html = render("listen", LISTEN);
    expect(html).toContain("Listening · speech to text");
    expect(html).toContain("This month $0.03 · 42 min");
    expect(html).toContain("Using Groq · Whisper Large v3 Turbo · free tier, then $0.04 per hour of audio · min 10 s");
    expect(html).toContain("If it fails: OpenRouter.");
    const choices = [...html.matchAll(/<label class="([^"]*)"><input type="radio" class="sr-only"[^>]*\/>([^<]+)<\/label>/g)];
    expect(choices.map((c) => c[2])).toEqual(["Automatic", "Groq", "OpenRouter", "Custom"]); // the Providers cards' order
    for (const c of choices) expect(c[1]).toContain("min-h-11");
    expect(html).toContain("grid grid-cols-2");
    expect(html).toContain("Automatic uses the providers you connected reliable first, free tiers before paid, then faster, each with its cheapest model that understands Indonesian, and switches when one fails.");
  });

  test("Automatic: Recommended, In use and the one checked radio sit on the same model, even when another provider is cheaper", () => {
    const NEMO = m({ id: "nvidia/nemotron-3.5-asr", provider: "openrouter", name: "Nemotron 3.5 ASR", price: { usd: 0.012, unit: "audio-hour" } });
    const view = { ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, keySaved: true, status: "ready" as const } : x)) };
    const a: ModelsAnswer = { ...LISTEN, models: [TURBO, LARGE, NEMO, W1], recommended: { id: "openrouter", model: NEMO.id } };
    const html = render("listen", a, { view });
    const models = [...html.matchAll(/<input type="radio" name="[^"]*"([^>]*)\/>.*?<span class="break-words text-sm font-medium text-foreground">([^<]+)</g)];
    expect(models.filter((x) => x[1]!.includes('checked=""')).map((x) => x[2])).toEqual(["Whisper Large v3 Turbo"]);
    expect(html.match(/>Recommended</g)).toHaveLength(1);
    const row = html.slice(html.indexOf(">Whisper Large v3 Turbo<"), html.indexOf("aria-label=\"Try Whisper Large v3 Turbo\""));
    expect(row).toContain(">Recommended<");
    expect(row).toContain(">In use<");
    // With a provider chosen, that provider's own pick is checked as before.
    const only = render("listen", a, { view: { ...view, choice: { ...view.choice!, listen: { primary: "openrouter", models: { openrouter: W1.id }, voices: {} } } } });
    expect(only).toMatch(/<input type="radio" name="[^"]*" checked=""[^>]*\/>.*?>Whisper 1</);
  });

  test("models read their price and languages in words, with Recommended and In use; prices say where they come from", () => {
    const html = render("listen", LISTEN);
    for (const t of ["2 listening models from Groq", "$0.111 per hour of audio · min 10 s", "Many languages", "Prices from Groq&#x27;s price list (Dec 2026).", "Prices from OpenRouter, updated 1 h ago."]) expect(html).toContain(t);
    expect(html.match(/>Recommended</g)).toHaveLength(1);
    expect(html.match(/>In use</g)).toHaveLength(1);
    expect(html).toContain('aria-label="Try Whisper Large v3 Turbo"');
    expect(html).toMatch(/<button[^>]*class="[^"]*max-sm:min-h-11[^"]*"[^>]*aria-label="Try Whisper 1"/);
    expect(html.indexOf("from Groq")).toBeLessThan(html.indexOf("OpenRouter</span>")); // the provider in use comes first
  });

  test("a provider without a key still lists its models, but Use and Try stay off and Add key leads to its card", () => {
    const html = render("listen", LISTEN);
    expect(html).toContain("Add an OpenRouter key in Providers to use these models.");
    expect(html).toMatch(/<button(?=[^>]*disabled="")[^>]*aria-label="Try Whisper 1"/);
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*aria-label="Try Whisper Large v3 Turbo"/);
    expect(html).toContain("Set Custom&#x27;s address in Providers to list its models.");
  });

  test("speaking: only models for the language by default; Show all; free variants are tagged; Groq's English model hides", () => {
    const html = render("speak", SPEAK);
    expect(html).toContain("$15 per 1M characters");
    expect(html).toContain("Speaks Indonesian");
    expect(html).toContain("Free variant, limited");
    expect(html).not.toContain("Orpheus English");
    expect(html).toContain("1 speaking model from Groq, 0 in Indonesian");
    expect(html).toContain("Show all 1"); // one control: no separate "Only Indonesian" box
    expect(html).not.toContain("Only Indonesian");
    expect(html).toContain("$15 per 1M characters · ≈ $0.81 per hour of speech"); // 15 characters a second
    expect(html).toContain("This server lists no speaking models. Type the model name:");
    expect(html).toContain("Nothing can speak yet. Add a key in Providers.");
    expect(html).toContain("Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.");
  });

  test("speaking: the voices of the model in focus, in the language first, never the old Female/Male grid", () => {
    const html = render("speak", SPEAK);
    expect(html).toContain('data-spot="speech-voice"');
    expect(html).toContain("2 voices in Indonesian");
    expect(html).toContain("Show all 3 voices");
    expect(html).toContain('aria-label="Play a sample of Gadis"');
    expect(html).not.toContain("Harper");
    expect(html).not.toContain("Female 1");
    expect(html).toMatch(/<input type="radio"(?=[^>]*checked="")[^>]*value="id-Gadis"/);
    expect(html).toMatch(/<input type="radio"(?=[^>]*disabled="")[^>]*value="id-Gadis"/); // OpenRouter has no key yet
    expect(html).toMatch(/<button[^>]*class="[^"]*size-11[^"]*"[^>]*aria-label="Play a sample of Ardi"/);
  });

  test("loading, a failed read, a failed and a stale provider list, and a primary that narrows the list", () => {
    expect(render("listen", undefined, { loading: true })).toContain("Getting Groq&#x27;s models…");
    const failed = render("listen", undefined, { error: new Error("GET failed (500)") });
    expect(failed).toContain("Couldn&#x27;t get the models: GET failed (500).");
    expect(failed).toContain(">Try again</button>");
    const lists = render("listen", { ...LISTEN, providers: [{ id: "openrouter", state: "failed", fetchedAt: null, why: "timeout" }, { ...ok("groq"), state: "stale" }] });
    expect(lists).toContain("Couldn&#x27;t get OpenRouter&#x27;s models right now.");
    expect(lists).not.toContain("timeout");
    expect(lists.indexOf("from Groq")).toBeLessThan(lists.indexOf("Couldn&#x27;t get OpenRouter")); // a failed list goes last
    expect(lists).toContain("Showing the list from 1 h ago; Groq isn&#x27;t answering.");
    const only = render("listen", LISTEN, { view: { ...VIEW, choice: { ...VIEW.choice!, listen: { primary: "groq", models: {}, voices: {} } } } });
    expect(only).not.toContain("Whisper 1");
    expect(only).not.toContain("Automatic picks");
  });

  test("read-only disables every choice and Try", () => {
    const html = render("listen", LISTEN, { write: false });
    expect(html).not.toMatch(/<input type="radio"(?![^>]*disabled="")/);
    expect(html).not.toMatch(/<button(?![^>]*disabled="")[^>]*aria-label="Try /);
  });
});

describe("the words and picks behind the section", () => {
  test("usingWords, monthLine, chosenModel, voiceOfModel and fitsLang", () => {
    const name = (id: string) => ({ groq: "Groq", openrouter: "OpenRouter", server: "Custom" })[id]!;
    expect(usingWords({ ...LISTEN, then: [] }, "listen", name).then).toBe("Nothing takes over if it fails. Add another provider's key.");
    expect(usingWords({ ...SPEAK, using: { id: "openrouter", model: MAI.id, voice: "id-Gadis" } }, "speak", name).using).toBe("Using OpenRouter · MAI Voice 2.1 Flash · Gadis · $15 per 1M characters");
    expect(monthLine({ ...VIEW, monthByRole: undefined }, "speak")).toBe("");
    expect(monthLine(VIEW, "speak")).toBe("This month $0.01 · 3,100 characters");
    expect(chosenModel(LISTEN, VIEW, "openrouter")).toBeNull();
    expect(chosenModel(LISTEN, { ...VIEW, choice: { ...VIEW.choice!, listen: { primary: null, models: { openrouter: W1.id }, voices: {} } } }, "openrouter")).toBe(W1.id);
    expect(voiceOfModel(MAI, "nope", "id")).toBe("id-Gadis");
    expect(voiceOfModel(MAI, "id-Ardi", "id")).toBe("id-Ardi");
    expect(voiceOfModel({ ...MAI, voices: [] }, "my-voice", "id")).toBe("my-voice");
    expect([fitsLang(ORPHEUS, "id"), fitsLang(MAI, "id"), fitsLang(TURBO, "id")]).toEqual([false, true, true]);
  });

  test("a long voice list gets Find; a voice row says gender and language; an unlisted Custom voice can be typed", () => {
    const many = { ...MAI, voices: Array.from({ length: FIND_OVER + 1 }, (_, i) => v(`id-${i}`, `Voice ${i}`, "female", "id")) };
    const html = renderToStaticMarkup(createElement(VoicePicker, { model: many, lang: "id", selected: null, disabled: false, onPick: () => {} }));
    expect(html).toContain('aria-label="Find a voice"');
    expect(voiceFacts(v("en-US-Harper", "Harper", "female", "en"))).toBe("Female · English");
    const none = renderToStaticMarkup(createElement(VoicePicker, { model: { ...MAI, voices: [], provider: "server" }, lang: "id", selected: null, disabled: false, onPick: () => {} }));
    expect(none).toContain("This server doesn&#x27;t list its voices. Type one:");
    const noLang = renderToStaticMarkup(createElement(VoicePicker, { model: ORPHEUS, lang: "id", selected: null, disabled: false, onPick: () => {} }));
    expect(noLang).toContain("This model has no Indonesian voice. Pick another model, or show all voices.");
  });
});
