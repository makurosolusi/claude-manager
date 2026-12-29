import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chosenModel, ListenView, monthLine, underPrimary, useModelBody, usingLine, whyNotUsed } from "../src/web/components/speech.role.tsx";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import { fitsLang, type ModelsAnswer, type SpeechModel } from "../src/web/lib/speech.models.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name">): ProviderView =>
  ({ can: ["listen", "speak"], listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const VIEW: SpeechView = {
  providers: [p({ id: "openrouter", name: "OpenRouter" }), p({ id: "openai", name: "OpenAI", keySaved: true, status: "ready", free: true }), p({ id: "server", name: "Custom" })],
  cant: { listen: null, speak: null }, oldKeys: [], listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0.04,
  choice: { listen: { primary: null, models: {}, voices: {} }, speak: { primary: null, models: {}, voices: {} } },
  custom: { baseUrl: "", addressProblem: null, open: false },
  monthByRole: { listen: { usd: 0.03, seconds: 2520 }, speak: { usd: 0.01, chars: 3100 } },
};
const m = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel =>
  ({ role: "listen", languages: null, voices: [], price: null, source: "live", ...over });
const TURBO = m({ id: "whisper-large-v3-turbo", provider: "openai", name: "Whisper Large v3 Turbo", price: { usd: 0.04, unit: "audio-hour", minSeconds: 10 }, source: "builtin" });
const LARGE = m({ id: "whisper-large-v3", provider: "openai", name: "Whisper Large v3", price: { usd: 0.111, unit: "audio-hour", minSeconds: 10 }, source: "builtin" });
const W1 = m({ id: "openai/whisper-1", provider: "openrouter", name: "Whisper 1", price: { usd: 0.36, unit: "audio-hour" } });
const ok = (id: "openai" | "openrouter" | "server") => ({ id, state: "ok" as const, fetchedAt: new Date(NOW - 3_600_000).toISOString() });
const LISTEN: ModelsAnswer = {
  role: "listen", lang: "id", models: [TURBO, LARGE, W1], providers: [ok("openrouter"), ok("openai"), { id: "server", state: "no-address", fetchedAt: null }],
  recommended: { id: "openai", model: TURBO.id }, using: { id: "openai", model: TURBO.id }, then: ["openrouter"],
};
const v = (id: string, label: string, gender: "female" | "male" | null, lang: string | null) => ({ id, label, gender, lang });
const MAI = m({ id: "microsoft/mai-voice-2.1-flash", provider: "openrouter", role: "speak", name: "MAI Voice 2.1 Flash", languages: ["id", "en"], price: { usd: 15, unit: "mchar" },
  voices: [v("id-Gadis", "Gadis", "female", "id"), v("en-US-Harper", "Harper", "female", "en")] });
const ORPHEUS = m({ id: "canopylabs/orpheus-v1-english", provider: "openai", role: "speak", name: "Orpheus English", languages: ["en"], price: { usd: 22, unit: "mchar" }, voices: [v("autumn", "Autumn", "female", "en")] });
const run = async () => {};
const render = (data: ModelsAnswer | undefined, over: { view?: SpeechView; write?: boolean; error?: Error; loading?: boolean } = {}) =>
  renderToStaticMarkup(createElement(ListenView, { view: over.view ?? VIEW, write: over.write ?? true, now: NOW, onChoice: run, onRefresh: () => {},
    models: { data, error: over.error, loading: over.loading ?? false } }));
const choosing = (primary: "openai" | "openrouter" | "server", models: Partial<Record<"openai" | "openrouter" | "server", string>> = {}, over: Partial<SpeechView> = {}): SpeechView =>
  ({ ...VIEW, ...over, choice: { ...VIEW.choice!, listen: { primary, models, voices: {} } } });

describe("Use › Speech to text", () => {
  test("closed: who listens and the price on one line; open: four provider choices that are 44 px on phones, Automatic first and explained", () => {
    const html = render(LISTEN);
    expect(html).toContain("Speech to text (listens to you)");
    expect(html.slice(0, html.indexOf("</summary>"))).toContain("OpenAI · Whisper Large v3 Turbo · $0.04 per hour of audio · min 10 s");
    expect(html).toContain("This month $0.03 · 42 min");
    const choices = [...html.matchAll(/<label class="([^"]*)"><input type="radio" class="sr-only"[^>]*\/>([^<]+)<\/label>/g)];
    expect(choices.map((c) => c[2])).toEqual(["Automatic", "OpenRouter", "OpenAI", "Custom"]); // the tabs' order
    for (const c of choices) expect(c[1]).toContain("min-h-11");
    expect(html).toContain("grid grid-cols-2");
    expect(html).toContain("Automatic picks the most reliable provider you connected, with its cheapest model that understands Indonesian.");
  });

  test("Automatic: Recommended, In use and the one checked radio sit on the same model, even when another provider is cheaper", () => {
    const NEMO = m({ id: "nvidia/nemotron-3.5-asr", provider: "openrouter", name: "Nemotron 3.5 ASR", price: { usd: 0.012, unit: "audio-hour" } });
    const providers = VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, keySaved: true, status: "ready" as const } : x));
    const a: ModelsAnswer = { ...LISTEN, models: [TURBO, LARGE, NEMO, W1], recommended: { id: "openrouter", model: NEMO.id } };
    const html = render(a, { view: { ...VIEW, providers } });
    const models = [...html.matchAll(/<input type="radio"([^>]*size-4[^>]*)\/>.*?<span class="text-sm font-medium[^"]*">([^<]+)</g)];
    expect(models).toHaveLength(4);
    expect(models.filter((x) => x[1]!.includes('checked=""')).map((x) => x[2])).toEqual(["Whisper Large v3 Turbo"]);
    expect(html.match(/>Recommended</g)).toHaveLength(1);
    expect(html.match(/>In use</g)).toHaveLength(1);
    // With a provider chosen, that provider's own pick is checked as before.
    expect(render(a, { view: choosing("openrouter", { openrouter: W1.id }, { providers }) })).toMatch(/<input type="radio"(?=[^>]*size-4)(?=[^>]*checked="")[^>]*\/><span[^>]*><span[^>]*>Whisper 1</);
  });

  test("models read their price and languages in words; prices say where they come from; the provider in use comes first", () => {
    const html = render(LISTEN);
    for (const t of ["2 listening models from OpenAI", "$0.111 per hour of audio · min 10 s · Many languages", "Prices from OpenAI&#x27;s price list (Dec 2026).", "Prices from OpenRouter, updated 1 h ago."]) expect(html).toContain(t);
    expect(html.indexOf("models from OpenAI")).toBeLessThan(html.indexOf("model from OpenRouter"));
  });

  test("a provider without a key still lists its models, but they can't be picked and Add key leads to its tab", () => {
    const html = render(LISTEN);
    expect(html).toContain("Add an OpenRouter key in step 1 to use these models.");
    expect(html).toMatch(/<input type="radio"(?=[^>]*disabled="")[^>]*\/><span[^>]*><span[^>]*>Whisper 1</);
    expect(html).toContain("Set Custom&#x27;s address in step 1 to list its models.");
  });

  test("loading, a failed read, a failed and a stale provider list", () => {
    expect(render(undefined, { loading: true })).toContain("Getting the models…");
    const failed = render(undefined, { error: new Error("GET failed (500)") });
    expect(failed).toContain("Couldn&#x27;t get the models: GET failed (500).");
    expect(failed).toContain(">Try again</button>");
    const lists = render({ ...LISTEN, providers: [{ id: "openrouter", state: "failed", fetchedAt: null, why: "timeout" }, { ...ok("openai"), state: "stale" }] });
    expect(lists).toContain("Couldn&#x27;t get OpenRouter&#x27;s models right now.");
    expect(lists).not.toContain("timeout");
    expect(lists.indexOf("models from OpenAI")).toBeLessThan(lists.indexOf("Couldn&#x27;t get OpenRouter")); // a failed list goes last
    expect(lists).toContain("Showing the list from 1 h ago; OpenAI isn&#x27;t answering.");
  });

  test("Custom chosen without a listening model says so instead of passing off the old provider as chosen", () => {
    const view = choosing("server", {}, { custom: { baseUrl: "https://example.invalid/v1", addressProblem: null, open: true } });
    const a: ModelsAnswer = { ...LISTEN, using: { id: "openrouter", model: W1.id }, recommended: { id: "openrouter", model: W1.id }, then: [], providers: [ok("openrouter"), ok("openai"), ok("server")] };
    const html = render(a, { view });
    expect(html).toContain("You chose Custom, but it has no listening model yet: type its name here. OpenRouter listens until then.");
    expect(html.slice(0, html.indexOf("</summary>"))).toContain("OpenRouter · Whisper 1");
    expect(html).toContain("This server lists no listening models. Type the model name:");
    // Typed by hand: in use, and the field shows it.
    const named = render({ ...a, using: { id: "server", model: "my-whisper" } }, { view: choosing("server", { server: "my-whisper" }, { custom: view.custom }) });
    expect(named).toContain("Custom · my-whisper");
    expect(named).toContain('value="my-whisper"');
    expect(named).not.toContain("You chose Custom, but");
  });

  test("read-only disables every choice", () => {
    expect(render(LISTEN, { write: false })).not.toMatch(/<input type="radio"(?![^>]*disabled="")/);
  });
});

test("the words and picks behind the rows", () => {
  const speak: ModelsAnswer = { role: "speak", lang: "id", models: [MAI, ORPHEUS], providers: [ok("openrouter"), ok("openai")], recommended: null, using: { id: "openrouter", model: MAI.id, voice: "id-Gadis" }, then: [] };
  expect(usingLine(speak, VIEW)).toBe("OpenRouter · MAI Voice 2.1 Flash · Gadis (female) · ≈ $0.81 per hour of speech");
  const keyless: SpeechView = { ...VIEW, providers: VIEW.providers.map((x) => ({ ...x, keySaved: false })) };
  expect(usingLine({ ...speak, using: null }, keyless)).toBe("Nothing can speak yet. Add a key in step 1.");
  expect(usingLine({ ...speak, using: null }, VIEW)).toBe("Nothing can speak right now."); // a key is saved: don't ask for one
  expect(usingLine({ ...speak, using: null, providers: [{ id: "openai", state: "failed", fetchedAt: null }] }, VIEW)).toBe("Couldn't get the models right now.");
  expect(monthLine({ ...VIEW, monthByRole: undefined }, "speak")).toBe("");
  expect(monthLine(VIEW, "speak")).toBe("This month $0.01 · 3,100 characters");
  expect(chosenModel(LISTEN, VIEW, "openrouter")).toBeNull();
  expect(chosenModel(LISTEN, choosing("openai", { openrouter: W1.id }), "openrouter")).toBe(W1.id);
  expect([fitsLang(ORPHEUS, "id"), fitsLang(MAI, "id"), fitsLang(TURBO, "id")]).toEqual([false, true, true]);
  expect(underPrimary(speak, "openai")).toMatchObject({ models: [ORPHEUS], providers: [{ id: "openai" }] });
  expect(underPrimary(speak, null)).toBe(speak);
  expect(whyNotUsed(LISTEN, VIEW)).toBeNull(); // Automatic
  expect(whyNotUsed({ ...LISTEN, using: null }, choosing("openai"))).toBe("You chose OpenAI, but it can't listen right now. Nothing listens until then.");
  // A model of another provider puts that provider first, so the click changes what runs.
  expect(useModelBody("openrouter", "x", null, "openai")).toEqual({ id: "openrouter", model: "x", primary: "openrouter" });
  expect(useModelBody("openai", "x", null, "openai")).toEqual({ id: "openai", model: "x" });
  expect(useModelBody("openai", "x", "openai", "openrouter")).toEqual({ id: "openai", model: "x" });
});
