import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderPanel, TestResult } from "../src/web/components/speech.providers.tsx";
import { tabWords } from "../src/web/components/voice.step.connect.tsx";
import { OrderEditor, OrderMode } from "../src/web/components/speech.order.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import {
  fmtMs, healthWords, inOrder, monthWords, moved, orderLine, orderOf, savedDiffers, seedOrder, speechError,
  type ProviderHealthView, type ProviderTest, type ProviderView, type SpeechView,
} from "../src/web/lib/speech.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const MONTH = { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 };
const UNUSED: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: MONTH };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: UNUSED, free: false, ...over });
const address = (baseUrl: string, defaultUrl = baseUrl, problem: string | null = null) => ({ baseUrl, defaultUrl, problem });
const VIEW: SpeechView = {
  providers: [
    p({ id: "server", name: "Speech server", can: ["speak"], speak: 0, keySaved: true, status: "ready", free: true, address: address("https://tts.example/v1", "https://default.example/v1") }),
    p({ id: "openai", name: "OpenAI", can: ["listen"], listen: 0, keyUrl: "https://platform.openai.com/api-keys", free: true, address: address("https://api.openai.com/v1") }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1, keyUrl: "https://openrouter.ai/keys", address: address("https://openrouter.ai/api/v1") }),
  ],
  cant: { listen: null, speak: null },
  oldKeys: [],
  listenReady: false,
  speakReady: true,
  auto: true,
  saved: { listen: ["openai", "openrouter"], speak: ["server", "openrouter"] },
  last: { listen: null, speak: null },
  monthUsd: 0,
  custom: { baseUrl: "https://tts.example/v1", addressProblem: null, open: false },
};
const noop = () => {};
const panel = (id: ProviderView["id"], over: Partial<ProviderView> = {}, view = VIEW, checking = false) => {
  const v = { ...view, providers: view.providers.map((x) => (x.id === id ? { ...x, ...over } : x)) };
  return renderToStaticMarkup(createElement(ProviderPanel, { p: v.providers.find((x) => x.id === id)!, view: v, disabled: false, now: NOW, checking, onView: noop, onReload: noop }));
};
const order = (view: SpeechView) => renderToStaticMarkup(createElement("div", null,
  createElement(OrderMode, { view, disabled: false, onAuto: noop, onOrder: noop }), !view.auto && createElement(OrderEditor, { view, disabled: false, onOrder: noop })));
const mine = (view = VIEW): SpeechView => ({ ...view, auto: false });

test("the provider row: Custom without an address is not set up, OpenAI without a key has no key, an unusable address is to be fixed", () => {
  const custom = VIEW.providers[0]!;
  const row = (over: Partial<ProviderView>) => tabWords({ ...custom, status: "needs-key", ...over }, NOW, false).text;
  expect(row({ address: address("", "") })).toBe("Not set up");
  expect(tabWords(VIEW.providers[1]!, NOW, false).text).toBe("No key");
  expect(row({ status: "ready", address: address("", "", "That address can't be used.") })).toBe("Fix address");
  expect(row({ address: address("", "", "That address can't be used.") })).not.toBe("Not set up");
});

describe("a provider's panel", () => {
  test("no key: the key field with a link to get one, the address in use, and the test only once there is something to test", () => {
    const html = panel("openai");
    for (const t of ["Get an OpenAI key", 'href="https://platform.openai.com/api-keys"', 'placeholder="Paste the key"', 'value="https://api.openai.com/v1"', "Save the key and the connection is tested at once."]) expect(html).toContain(t);
    expect(html).toContain("Your key and your voice go only to this address.");
    expect(html).not.toContain("Test connection");
    expect(html).not.toContain(">Reset<"); // it is the default already
    expect(html).not.toContain("secret set");
  });

  test("a saved, working key hides the field behind Replace; a refused key keeps it open", () => {
    const saved = panel("server");
    expect(saved).not.toContain('type="password"');
    expect(saved).toContain('aria-label="Replace the Speech server key"');
    expect(saved).toContain('aria-label="Remove the Speech server key"');
    expect(saved).toMatch(/<button(?![^>]*disabled="")[^>]*>.*?Test connection<\/button>/);
    const refused = panel("server", { status: "refused" });
    expect(refused).toContain('type="password"');
    for (const t of ["Key refused", "Paste a new key."]) expect(refused).toContain(t);
    expect(refused).toMatch(/>Remove<\/button>/);
  });

  test("an address of your own offers Reset with the default it goes back to, and says when it can't be used", () => {
    const html = panel("server");
    expect(html).toContain('aria-label="Reset the Speech server address"');
    expect(html).toContain("Reset goes back to https://default.example/v1.");
    expect(panel("openai", { address: address("", "https://api.openai.com/v1", "That address can't be used.") })).toContain("That address can&#x27;t be used.");
  });

  test("Custom: its spots for old links and the no-key switch; without a key it can be tested once that is on", () => {
    const html = panel("server");
    for (const s of ["voice-key", "voice-server"]) expect(html).toContain(`data-spot="${s}"`);
    expect(html).toContain('role="switch" aria-checked="false" aria-label="No key needed"');
    expect(panel("openai")).not.toContain('aria-label="No key needed"');
    const open = panel("server", { keySaved: false, status: "ready" }, { ...VIEW, custom: { ...VIEW.custom!, open: true } });
    for (const t of ["No key needed", "(optional)", "Test connection"]) expect(open).toContain(t);
  });

  test("this month's use, and no stale line while the check on opening runs", () => {
    expect(panel("server", { health: { ...UNUSED, lastOkAt: ago(60), calls7d: 4, okRate7d: 1, month: { ...MONTH, speakChars: 3100 } } })).toContain("This month 3,100 characters spoken");
    expect(panel("server", {}, VIEW, true)).not.toContain("Test connection checks it."); // the tab says Checking…
    expect(monthWords({ usd: 0.03, listenSec: 2520, speakChars: 0, unpriced: 0 })).toBe("42 min heard · $0.03");
    expect(monthWords({ ...MONTH, listenSec: 20 }, true)).toBe("1 min heard");
    expect(monthWords(MONTH)).toBe("");
    expect([fmtMs(400), fmtMs(30), fmtMs(1250), fmtMs(12_400), fmtMs(null)]).toEqual(["0.4 s", "0.1 s", "1.3 s", "12 s", ""]);
  });

  test("the tabs' order is OpenRouter, OpenAI, Custom, whatever the server's order is", () => {
    expect(inOrder(VIEW.providers).map((x) => x.id)).toEqual(["openrouter", "openai", "server"]);
  });
});

describe("the connection test's answer", () => {
  const counts = { listen: 4, speak: 3, live: 2, realtime: 5, other: 1, unknown: 0 };
  const result = (r: ProviderTest, id: "server" | "openai" = "server") => renderToStaticMarkup(createElement(TestResult, { p: VIEW.providers.find((p) => p.id === id)!, result: r }));
  const cells = (html: string) => [...html.matchAll(/<dt[^>]*>([^<]+)<span[^>]*>[^<]*<\/span><\/dt><dd[^>]*>(\d+)</g)].map((m) => `${m[1]} ${m[2]}`);

  test("counts the models per use; Unknown only when there are some", () => {
    const html = result({ ok: true, counts, ms: 420 });
    expect(html).toContain("Connected in 0.4 s. Models found:");
    expect(cells(html)).toEqual(["Speech to text 4", "Text to speech 3", "Live 2", "Realtime 5", "Other 1"]);
    const some = result({ ok: true, counts: { ...counts, unknown: 2 }, ms: 420 });
    expect(cells(some).at(-1)).toBe("Unknown 2");
    expect(some).toContain("names that are not recognised");
    expect(some).not.toContain("the provider doesn&#x27;t say");
  });

  const zero = { listen: 0, speak: 0, live: 0, realtime: 0, other: 0, unknown: 0 };
  test("no voice model: how many the server lists, what to do at a proxy, and the names behind a fold", () => {
    const html = result({ ok: true, counts: zero, ms: 1100, none: { listed: 24, names: ["gpt-5", "gpt-5-mini"] } });
    expect(html).toContain("Connected in 1.1 s. Your server lists 24 models, but none of them is for voice.");
    expect(html).toContain("If you use a proxy, turn its voice models on there (for example gpt-transcribe, tts-1, gpt-realtime-2.1-mini), then test again.");
    expect(html).toMatch(/<details><summary[^>]*>Show the names<\/summary>.*gpt-5-mini.*<\/details>/s);
    expect(cells(html)).toEqual([]);
    // A name nobody knows may still be a voice model: nothing is claimed about it.
    expect(result({ ok: true, counts: { ...zero, unknown: 1 }, ms: 90, none: { listed: 2, names: ["gpt-5", "house"] } })).toContain("but no known voice model is among them.");
    expect(result({ ok: true, counts: zero, ms: 90, none: { listed: 0, names: [] } })).toContain("Your server lists no models.");
    expect(result({ ok: true, counts: zero, ms: 90, none: { listed: 3, names: ["a", "b", "c"] } }, "openai")).not.toContain("proxy");
  });

  test("a failure says the plain reason and shows no counts", () => {
    const html = result({ ok: false, reason: "Speech server refused this key.", counts: zero, ms: 90 });
    expect(html).toContain("Speech server refused this key.");
    expect(cells(html)).toEqual([]);
  });
});

test("every provider state reads its badge, tone and line from the table", () => {
  const openai = VIEW.providers[1]!;
  const saved = { ...openai, keySaved: true, status: "ready" as const };
  const h = (over: Partial<ProviderHealthView>) => ({ ...saved, health: { ...UNUSED, ...over } });
  expect(healthWords(openai, NOW)).toEqual({ tone: "neutral", badge: "Needs a key", line: null });
  expect(healthWords(saved, NOW)).toEqual({ tone: "neutral", badge: "Key saved", line: "Not used yet. Test connection checks it." });
  expect(healthWords({ ...saved, keySaved: false }, NOW).badge).toBe("No key needed");
  expect(healthWords(saved, NOW, true)).toEqual({ tone: "info", badge: "Checking…", line: null });
  expect(healthWords(h({ lastOkAt: ago(2), p50Ms: 400, calls7d: 50, okRate7d: 0.98 }), NOW))
    .toEqual({ tone: "success", badge: "Working", line: "Last worked 2 min ago · 0.4 s typical · 98% ok (7 days)" });
  expect(healthWords(h({ lastOkAt: ago(2), calls7d: 10, okRate7d: 0.7 }), NOW)).toEqual({ tone: "warning", badge: "Unsteady", line: "3 of the last 10 calls failed; the next one takes over." });
  expect(healthWords(h({ lastOkAt: ago(2), calls7d: 50, okRate7d: 0.98, lastFail: { at: ago(30), cls: "server" } }), NOW).badge).toBe("Unsteady");
  expect(healthWords(h({ lastOkAt: ago(2), calls7d: 50, okRate7d: 0.98, lastFail: { at: ago(90), cls: "server" } }), NOW).badge).toBe("Working");
  const until = "2026-12-21T14:30:00";
  expect(healthWords({ ...saved, status: "limit", until }, NOW)).toEqual({ tone: "warning", badge: "Limit reached until 14:30", line: "Others cover until then." });
  expect(healthWords({ ...saved, status: "down", until: "2026-12-21T14:05:00" }, NOW)).toEqual({ tone: "danger", badge: "Not answering", line: "Tried again after 14:05. Others cover meanwhile." });
  expect(healthWords({ ...saved, status: "refused" }, NOW, true)).toEqual({ tone: "danger", badge: "Key refused", line: "Paste a new key." });
});

test("a refused save shows the server's own sentence, never the method, path and status", () => {
  const why = "That does not look like an OpenRouter key: 16 or more letters, digits or . _ ~ + / = - with no spaces.";
  expect(speechError(new ApiWriteError("PUT", "/api/speech/key/openrouter", 400, why))).toBe(why);
  expect(speechError(new Error("offline"))).toBe("offline");
});

describe("Automatic | My order", () => {
  test("Automatic is a 44 px segmented radio group with its copy and the order in use, keys only", () => {
    const html = order(VIEW);
    expect(html).toContain('data-spot="speech-auto"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*class="[^"]*min-h-11[^"]*"[^>]*>Automatic</);
    expect(html).toContain("Automatic: the best working one goes first; if it fails, the next one takes over.");
    expect(orderLine(VIEW)).toEqual({ listen: "No provider with a key yet", speak: "Speech server" });
    const keyed = { ...VIEW, providers: VIEW.providers.map((x) => ({ ...x, keySaved: true, status: "ready" as const })) };
    expect(orderLine(keyed)).toEqual({ listen: "OpenAI → OpenRouter", speak: "Speech server → OpenRouter" });
    expect(html).not.toContain("Move OpenAI up");
  });

  test("a saved order that differs is said to be kept; switching seeds only roles with nothing saved", () => {
    expect(savedDiffers(VIEW)).toBe(false);
    const differs = { ...VIEW, saved: { listen: ["openrouter", "openai"] as const, speak: ["server"] as const } } as unknown as SpeechView;
    expect(savedDiffers(differs)).toBe(true);
    expect(order(differs)).toContain("Your earlier order is kept; choose My order to use it.");
    expect(seedOrder(VIEW)).toEqual([]);
    expect(seedOrder({ ...VIEW, saved: { listen: [], speak: ["server"] } })).toEqual([["listen", ["openai", "openrouter"]]]);
  });

  test("My order shows its copy and the editor; the editor moves up and down and keeps one per role", () => {
    const html = order(mine());
    expect(html).toContain("Your order. The next one still takes over when one fails.");
    expect(html).toContain('aria-label="Move OpenRouter up for listening"');
    // An arrow at the end is aria-disabled (it keeps focus after a move), not natively disabled.
    for (const label of ["Move OpenAI up for listening", "Move OpenRouter down for speaking"]) {
      expect(html).toMatch(new RegExp(`<button(?=[^>]*aria-disabled="true")(?![^>]* disabled="")[^>]*aria-label="${label}"`));
    }
    expect(html).toMatch(/<button(?![^>]*disabled="")(?=[^>]*class="[^"]*size-11)[^>]*aria-label="Move OpenRouter up for listening"/);
    expect(moved(["openai", "openrouter"], "openrouter", -1)).toEqual(["openrouter", "openai"]);
    expect(moved(["openai", "openrouter"], "openai", 1)).toEqual(["openrouter", "openai"]);
    expect(moved(["openai", "openrouter"], "openai", -1)).toEqual(["openai", "openrouter"]);
    expect(html).not.toContain("Keep at least one provider");
    const only = mine({ ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, listen: null } : x)) });
    const one = renderToStaticMarkup(createElement(OrderEditor, { view: only, disabled: false, onOrder: noop }));
    expect(orderOf(only, "listen")).toEqual(["openai"]);
    expect(one).toMatch(/role="switch" aria-checked="true" aria-label="Use OpenAI for listening" disabled="" title="Keep at least one provider that listens"/);
    expect(one).toContain('<p class="text-xs text-muted-foreground">Keep at least one provider that listens</p>');
    expect(one).toMatch(/role="switch" aria-checked="false" aria-label="Use OpenRouter for listening"(?! disabled)/);
  });
});
