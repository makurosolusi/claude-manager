import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SpeechProviderRows, summaryOf } from "../src/web/components/speech.providers.tsx";
import { ApiWriteError } from "../src/web/lib/api.write.ts";
import { ENTRIES, focusSection } from "../src/web/lib/settings.registry.ts";
import { firstOf, orderOf, speechError, statusWords, toggled, type ProviderView, type SpeechView } from "../src/web/lib/speech.client.ts";

const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name" | "can">): ProviderView =>
  ({ listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, free: false,
    health: { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } }, ...over });
const VIEW: SpeechView = {
  providers: [
    p({ id: "server", name: "Speech server", can: ["speak"], speak: 0, keySaved: true, status: "ready" }),
    p({ id: "groq", name: "Groq", can: ["listen"], listen: 0, keyUrl: "https://console.groq.com/keys" }),
    p({ id: "openrouter", name: "OpenRouter", can: ["listen", "speak"], listen: 1, speak: 1, keyUrl: "https://openrouter.ai/keys" }),
  ],
  listenReady: false,
  speakReady: true,
  auto: false,
  saved: { listen: ["groq", "openrouter"], speak: ["server", "openrouter"] },
  last: { listen: null, speak: null },
  monthUsd: 0,
};
const render = (view = VIEW) => renderToStaticMarkup(createElement(SpeechProviderRows, { view, disabled: false, onOrder: () => {}, onChanged: () => {} }));

describe("Speech providers card", () => {
  test("every row shows status, role toggles with their place, a masked key field and the free key links", () => {
    const html = render();
    for (const t of ["Speech server", "Groq", "OpenRouter", "Ready", "Needs a key", "Listens · 1st", "Listens · 2nd", "Speaks · 2nd", "Use first", "Get a free key"]) expect(html).toContain(t);
    expect(html).toContain('href="https://console.groq.com/keys"');
    expect(html).toContain('href="https://openrouter.ai/keys"');
    expect(html.match(/type="password"/g)).toHaveLength(3);
    expect(html).toContain("add a free Groq key");
    expect(html).not.toContain("secret set");
    expect(html).not.toContain("claude-manager");
  });

  test("the top line names what is missing: a key that listens, one that speaks, or nothing", () => {
    expect(summaryOf(VIEW)).toBe("Voice input needs a key that listens: add a free Groq key below (or OpenRouter).");
    const groqOnly = summaryOf({ ...VIEW, listenReady: true, speakReady: false });
    expect(groqOnly).toContain("Ready to listen.");
    expect(groqOnly).toContain("Conversation also need a key that speaks: OpenRouter or the speech server.");
    expect(summaryOf({ ...VIEW, listenReady: false, speakReady: false })).toContain("also need a key that speaks");
    expect(summaryOf({ ...VIEW, listenReady: true })).toStartWith("Ready to listen and speak.");
  });

  test("taps are 44 px on phones and the old voice-key link lands on the server row's key", () => {
    const html = render();
    expect(html).toMatch(/<button[^>]*class="[^"]*max-sm:min-h-11[^"]*"[^>]*aria-pressed="true"/);
    const server = html.indexOf('data-spot="speech-server"');
    expect(server).toBeGreaterThan(-1);
    expect(html.indexOf('data-spot="voice-key"')).toBeGreaterThan(server);
    expect(html.indexOf('data-spot="voice-key"')).toBeLessThan(html.indexOf('data-spot="speech-groq"'));
  });

  test("every speech spot in the registry is on the card and in Voice", () => {
    const html = render();
    const spots = ENTRIES.find((e) => e.id === "speech-providers")?.spots ?? [];
    expect(spots.map((s) => s.id)).toEqual(["speech-groq", "speech-openrouter", "speech-server"]);
    for (const s of spots) {
      expect(html).toContain(`data-spot="${s.id}"`);
      expect(focusSection(s.id)).toBe("voice");
    }
  });

  test("the only provider of a role can't be turned off; a problem state reads plainly", () => {
    expect(render()).not.toContain("Keep at least one provider");
    const html = render({ ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, speak: null } : x)) });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Keep at least one provider that speaks"/);
    expect(statusWords({ ...VIEW.providers[1]!, keySaved: true, status: "refused" })).toEqual({ text: "Key refused: paste a new one", bad: true });
    expect(statusWords({ ...VIEW.providers[1]!, keySaved: true, status: "limit", until: null })).toEqual({ text: "Limit used up", bad: true });
  });

  test("a refused save shows the server's own sentence, never the method, path and status", () => {
    const why = "That does not look like an OpenRouter key: 16 or more letters, digits or . _ ~ + / = - with no spaces.";
    expect(speechError(new ApiWriteError("PUT", "/api/speech/key/openrouter", 400, why))).toBe(why);
    expect(speechError(new Error("offline"))).toBe("offline");
  });
});

describe("order helpers", () => {
  test("orderOf, toggled and firstOf keep the list order", () => {
    expect(orderOf(VIEW, "listen")).toEqual(["groq", "openrouter"]);
    expect(toggled(VIEW, "listen", "groq")).toEqual(["openrouter"]);
    expect(toggled({ ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, speak: null } : x)) }, "speak", "server")).toBeNull();
    expect(toggled({ ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, listen: null } : x)) }, "listen", "openrouter")).toEqual(["groq", "openrouter"]);
    expect(firstOf(VIEW, "listen", "openrouter")).toEqual(["openrouter", "groq"]);
  });

  test("the last provider of a role says why its toggle is off, as a visible line", () => {
    const only = { ...VIEW, providers: VIEW.providers.map((x) => (x.id === "openrouter" ? { ...x, listen: null } : x)) };
    expect(render(only)).toContain('<p class="text-xs text-muted-foreground">Keep at least one provider that listens</p>');
    expect(render()).not.toContain("Keep at least one provider");
  });
});
