// QC25 (T-779 Settings › Voice models): regression tests for bugs seen on the isolated dashboard. Each fails on purpose until fixed.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Config } from "../src/config/config.store.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { failWords, RoleView } from "../src/web/components/speech.role.tsx";
import { SpeakView } from "../src/web/components/speech.speak.tsx";
import { SHOW_GROUPS } from "../src/web/lib/speech.gallery.ts";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import { article, checkPrice, estimateWords, hourUsd, rankModels, suggestModel, type ModelsAnswer, type SpeechModel } from "../src/web/lib/speech.models.client.ts";

const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: 0, speak: 0, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
/** A fresh install: no key anywhere, Automatic for both roles. */
const EMPTY: SpeechView = {
  providers: [
    p({ id: "groq", name: "Groq", can: ["listen", "speak"], free: true }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"] }),
    p({ id: "server", name: "Custom", can: ["listen", "speak"] }),
  ],
  listenReady: false, speakReady: false, auto: true,
  saved: { listen: ["groq", "openrouter", "server"], speak: ["openrouter", "groq", "server"] },
  last: { listen: null, speak: null }, monthUsd: 0,
  custom: { baseUrl: "https://example.invalid/v1", addressProblem: null, open: false },
};
const model = (i: number): SpeechModel => ({
  id: `vendor/tts-${i}`, provider: "openrouter", role: "speak", name: `TTS ${i}`, languages: null, voices: [{ id: "alloy", label: "Alloy", gender: null, lang: "en" }],
  price: null, source: "live",
});
/** What /api/speech/models answers with no key: OpenRouter's public list (48 speaking models, as seen live). */
const ANSWER: ModelsAnswer = {
  role: "speak", lang: "en", models: Array.from({ length: 48 }, (_, i) => model(i)),
  providers: [{ id: "openrouter", state: "ok", fetchedAt: new Date().toISOString() }, { id: "groq", state: "needs-key", fetchedAt: null }, { id: "server", state: "needs-key", fetchedAt: null }],
  recommended: null, using: null, then: [],
};
/** Settings › Voice › Speaking as the page draws it (voice first, speech.speak.tsx). */
const speak = (data: ModelsAnswer) => renderToStaticMarkup(
  <SpeakView view={EMPTY} write={true} now={Date.now()} onChoice={async () => {}} title="Speaking · text to speech" month="" providerPick={() => null}
    models={{ data, error: undefined, loading: false }} onRefresh={() => {}} />,
);
const render = () => speak(ANSWER);

test("Custom with 'No key needed' on is not badged 'Needs a key'", () => {
  // Seen: Providers › Custom, switch "No key needed" On; the card badge still reads "Needs a key".
  const cfg = { speech: { customOpen: true } } as unknown as Config;
  const v = speechView(cfg, () => null, [], Date.now());
  expect(v.providers.find((x) => x.id === "server")?.status).not.toBe("needs-key");
});

test("no-key hint reads 'an OpenRouter key', not 'a OpenRouter key'", () => {
  // Seen: Listening and Speaking, under OpenRouter's list: "Add a OpenRouter key in Providers to use these models."
  expect(render()).not.toContain("Add a OpenRouter key");
});

test("Automatic does not lay out every model of every provider (48 OpenRouter rows made the page ~8,800 px at 1440)", () => {
  // Seen: fresh install, Automatic: Listening lists 2 Groq + 38 OpenRouter rows and Speaking 1 + 48, all expanded.
  const groups = (render().match(/aria-label="TTS \d+ voices"/g) ?? []).length;
  expect(groups).toBe(SHOW_GROUPS);
  expect(render()).toContain(`Show ${48 - SHOW_GROUPS} more models`);
});

const priced = (id: string, usd: number, unit: "mchar" | "mtoken-audio", languages: string[] | null = null): SpeechModel =>
  ({ ...model(0), id, name: id, price: { usd, unit }, languages });
const MIXED = [priced("seed-audio", 2500, "mtoken-audio"), priced("tokens", 10, "mtoken-audio"), priced("pricey", 30, "mchar"), priced("cheap", 15, "mchar"), priced("french", 1, "mchar", ["fr"])];

test("models rank by an hourly estimate: language first, cheapest known, then token prices, then prices to check", () => {
  const fit = (m: SpeechModel) => m.languages === null || m.languages.includes("en");
  expect(rankModels(MIXED, fit).map((m) => m.id)).toEqual(["cheap", "pricey", "tokens", "seed-audio", "french"]);
  expect(hourUsd({ usd: 15, unit: "mchar" })).toBeCloseTo(0.81); // 15 characters a second
  expect(estimateWords({ usd: 15, unit: "mchar" }, "speak")).toBe("≈ $0.81 per hour of speech");
  expect(estimateWords({ usd: 10, unit: "mtoken-audio" }, "speak")).toBe("Price per audio token");
  expect(checkPrice({ usd: 2500, unit: "mtoken-audio" })).toBe(true);
  expect(checkPrice({ usd: 0.36, unit: "audio-hour" })).toBe(false);
  expect(suggestModel(MIXED, fit)?.id).toBe("cheap");
  expect(article("OpenRouter")).toBe("an");
  expect(article("Groq")).toBe("a");
});

test("with no key, Automatic still suggests one voice on top, ranked before a token price", () => {
  const html = speak({ ...ANSWER, models: [MIXED[0]!, MIXED[3]!] });
  expect(html).toContain("Suggested voice");
  expect(html).toContain("cheap via OpenRouter · ≈ $0.81 per hour of speech");
  expect(html).toContain("Add an OpenRouter key in Providers to use it.");
  expect(html.indexOf(">cheap<")).toBeLessThan(html.indexOf(">seed-audio<")); // ranked after the known price
});

test("listening still flags an implausible price in its model list", () => {
  const listen: ModelsAnswer = { ...ANSWER, role: "listen", models: [MIXED[0]!, MIXED[3]!].map((m) => ({ ...m, role: "listen" as const })) };
  const html = renderToStaticMarkup(
    <RoleView role="listen" view={EMPTY} write={true} now={Date.now()} onChoice={async () => {}} models={{ data: listen, error: undefined, loading: false }} onRefresh={() => {}} />,
  );
  expect(html).toContain(">Check price<");
  expect(html.match(/>Suggested</g)).toHaveLength(2); // the line on top and the row's badge
});

test("a refused model list reads plainly, not as a status code", () => {
  expect(failWords({ id: "server", name: "Custom" }, "answered 401")).toBe("Custom server didn't accept the request — check its address or key in Providers.");
  expect(failWords({ id: "openrouter", name: "OpenRouter" }, "timeout")).toBe("Couldn't get OpenRouter's models right now.");
});
