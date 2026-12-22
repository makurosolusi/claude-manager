import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SpeechProviderRows } from "../src/web/components/speech.providers.tsx";
import { OrderEditor } from "../src/web/components/speech.order.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { ENTRIES, focusSection } from "../src/web/lib/settings.registry.ts";
import {
  fmtMs, healthWords, monthWords, moved, orderLine, orderOf, savedDiffers, seedOrder, speechError,
  type ProviderHealthView, type ProviderView, type SpeechView,
} from "../src/web/lib/speech.client.ts";

const NOW = Date.parse("2026-12-21T10:00:00Z"); // test-only
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const MONTH = { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 };
const UNUSED: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: MONTH };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: UNUSED, free: false, ...over });
const VIEW: SpeechView = {
  providers: [
    p({ id: "server", name: "Speech server", can: ["speak"], speak: 0, keySaved: true, status: "ready", free: true }),
    p({ id: "openai", name: "OpenAI", can: ["listen"], listen: 0, keyUrl: "https://platform.openai.com/api-keys", free: true }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1, keyUrl: "https://openrouter.ai/keys" }),
  ],
  listenReady: false,
  speakReady: true,
  auto: true,
  saved: { listen: ["openai", "openrouter"], speak: ["server", "openrouter"] },
  last: { listen: null, speak: null },
  monthUsd: 0,
  custom: { baseUrl: "https://tts.example/v1", addressProblem: null, open: false },
};
const noop = () => {};
const custom = { onAddress: async () => {}, onOpen: async () => {} };
const render = (view = VIEW, checking = false) =>
  renderToStaticMarkup(createElement(SpeechProviderRows, { view, disabled: false, now: NOW, checking, onAuto: noop, onOrder: noop, onChanged: noop, custom }));
const mine = (view = VIEW): SpeechView => ({ ...view, auto: false });

describe("provider cards", () => {
  test("each card shows its name, what it does, a badge, and the free key links where a key is missing", () => {
    const html = render();
    for (const t of ["Speech server", "OpenAI", "OpenRouter", "Listens", "Speaks", "Needs a key", "Key saved", "Get a free key", "Get a key"]) expect(html).toContain(t);
    expect(html).toContain('href="https://platform.openai.com/api-keys"');
    expect(html).toContain('href="https://openrouter.ai/keys"');
    expect(html).not.toContain("secret set");
    expect(html).not.toContain("claude-manager");
  });

  test("a saved, working key hides the field behind Replace; a missing or refused key keeps it open", () => {
    expect(render().match(/type="password"/g)).toHaveLength(2); // OpenAI and OpenRouter have no key; the server's is saved
    expect(render()).toContain('aria-label="Replace the Speech server key"');
    const refused = { ...VIEW, providers: VIEW.providers.map((x) => (x.id === "server" ? { ...x, status: "refused" as const } : x)) };
    const html = render(refused);
    expect(html.match(/type="password"/g)).toHaveLength(3);
    expect(html).toContain("Key refused");
    expect(html).toContain("Paste a new key.");
    expect(html).toMatch(/>Remove<\/button>/);
  });

  test("every provider state reads its badge, tone and line from the table", () => {
    const openai = VIEW.providers[1]!;
    const saved = { ...openai, keySaved: true, status: "ready" as const };
    const h = (over: Partial<ProviderHealthView>) => ({ ...saved, health: { ...UNUSED, ...over } });
    expect(healthWords(openai, NOW)).toEqual({ tone: "neutral", badge: "Needs a key", line: null });
    expect(healthWords(saved, NOW)).toEqual({ tone: "neutral", badge: "Key saved", line: "Not used yet. Test everything checks it." });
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

  test("a card shows this month's use, and Checking… on every card with a key while a check runs", () => {
    const used = { ...VIEW, providers: VIEW.providers.map((x) => (x.id === "server" ? { ...x, health: { ...UNUSED, lastOkAt: ago(60), calls7d: 4, okRate7d: 1, month: { ...MONTH, speakChars: 3100 } } } : x)) };
    expect(render(used)).toContain("This month 3,100 characters spoken");
    expect(render(VIEW, true)).toContain("Checking…");
    expect(monthWords({ usd: 0.03, listenSec: 2520, speakChars: 0, unpriced: 0 })).toBe("42 min heard · $0.03");
    expect(monthWords({ ...MONTH, listenSec: 20 }, true)).toBe("1 min heard");
    expect(monthWords(MONTH)).toBe("");
    expect([fmtMs(400), fmtMs(30), fmtMs(1250), fmtMs(12_400), fmtMs(null)]).toEqual(["0.4 s", "0.1 s", "1.3 s", "12 s", ""]);
  });

  test("the plan's hints; the Custom card has Address and No key needed; the order folds last under Fallback order", () => {
    const html = render();
    for (const t of ["Many listening and speaking models, paid per use.", "Listening and speaking models straight from OpenAI, paid per use.",
      "Any OpenAI-compatible server: your own, or a service you pay for."]) expect(html).toContain(t);
    const server = html.indexOf('data-spot="speech-server"');
    const address = html.indexOf('data-spot="voice-server"');
    expect(address).toBeGreaterThan(server);
    expect(address).toBeLessThan(html.indexOf('data-spot="speech-openai"'));
    expect(html).toContain('placeholder="https://your-server/v1"');
    expect(html).toContain('value="https://tts.example/v1"');
    expect(html).toContain('role="switch" aria-checked="false" aria-label="No key needed"');
    expect(html.indexOf(">Fallback order</summary>")).toBeGreaterThan(html.indexOf('data-spot="speech-openrouter"'));
    expect(html.indexOf('data-spot="speech-auto"')).toBeGreaterThan(html.indexOf(">Fallback order</summary>"));
    const keyless = render({ ...VIEW, providers: [{ ...VIEW.providers[0]!, keySaved: false, status: "needs-key" }, VIEW.providers[1]!, VIEW.providers[2]!] });
    expect(keyless).toContain('placeholder="Paste the key (optional)"');
    expect(render({ ...VIEW, custom: { ...VIEW.custom!, addressProblem: "That address can't be used." } })).toContain("That address can&#x27;t be used.");
  });

  test("the old voice-key link lands on the server card's key, and every speech spot is on the card", () => {
    const html = render();
    const server = html.indexOf('data-spot="speech-server"');
    expect(server).toBeGreaterThan(-1);
    expect(html.indexOf('data-spot="voice-key"')).toBeGreaterThan(server);
    expect(html.indexOf('data-spot="voice-key"')).toBeLessThan(html.indexOf('data-spot="speech-openai"'));
    const spots = ENTRIES.find((e) => e.id === "speech-providers")?.spots ?? [];
    expect(spots.map((s) => s.id)).toEqual(["speech-auto", "speech-openai", "speech-openrouter", "speech-server", "voice-server"]);
    for (const s of spots) {
      expect(html).toContain(`data-spot="${s.id}"`);
      expect(focusSection(s.id)).toBe("voice");
    }
  });

  test("a refused save shows the server's own sentence, never the method, path and status", () => {
    const why = "That does not look like an OpenRouter key: 16 or more letters, digits or . _ ~ + / = - with no spaces.";
    expect(speechError(new ApiWriteError("PUT", "/api/speech/key/openrouter", 400, why))).toBe(why);
    expect(speechError(new Error("offline"))).toBe("offline");
  });
});

describe("card order and badge place", () => {
  const html = (v: SpeechView) => renderToStaticMarkup(createElement(SpeechProviderRows, { view: v, disabled: false, onAuto: () => {}, onOrder: () => {}, onChanged: () => {}, now: NOW }));
  const names = (v: SpeechView) => [...html(v).matchAll(/data-spot="speech-(openai|server|openrouter)"/g)].map((m) => m[1]);
  test("free-to-start OpenAI comes first and a keyless own server last; a keyed server stays first", () => {
    const keyless = { ...VIEW, providers: [{ ...VIEW.providers[0]!, keySaved: false, status: "needs-key" as const }, VIEW.providers[1]!, VIEW.providers[2]!] };
    expect(names(keyless)).toEqual(["openai", "openrouter", "server"]);
    expect(names(VIEW)).toEqual(["server", "openai", "openrouter"]);
  });
  test("every card puts its status badge in the same block as the name", () => {
    expect(html(VIEW).match(/flex flex-col gap-1\.5 sm:flex-row sm:items-start sm:justify-between/g)?.length).toBe(3);
  });
});

describe("Automatic | My order", () => {
  test("Automatic is a 44 px segmented radio group with its copy and the order in use, keys only", () => {
    const html = render();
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
    expect(render(differs)).toContain("Your earlier order is kept; choose My order to use it.");
    expect(seedOrder(VIEW)).toEqual([]);
    expect(seedOrder({ ...VIEW, saved: { listen: [], speak: ["server"] } })).toEqual([["listen", ["openai", "openrouter"]]]);
  });

  test("My order shows its copy and the editor; the editor moves up and down and keeps one per role", () => {
    const html = render(mine());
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
