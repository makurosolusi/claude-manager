import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { RETIRED_NOTICE } from "../src/speech/speech.config.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";

const NOW = new Date(2026, 11, 21, 12).getTime(); // local time: the month starts on the 1st, local
const DAY = 86_400_000;
const cfg = (speech: unknown) => ({ speech }) as unknown as Config;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const keyed = () => "print";

/** Rows as calls with the key and address in use write them. */
const marked = (rows: UsageRow[]): UsageRow[] => rows.map((r) => ({ ...r, print: keyed() }));
const ROWS = marked([
  { at: new Date(2026, 10, 30).toISOString(), id: "openai", role: "listen", ok: true, seconds: 600, usd: 1, ms: 300 }, // last month
  { at: at(3 * DAY), id: "openai", role: "listen", ok: true, seconds: 60, usd: 0.01, ms: 400 },
  { at: at(2 * DAY), id: "openai", role: "listen", ok: false, cls: "server", usd: null },
  { at: at(DAY), id: "openai", role: "listen", ok: true, seconds: 30, usd: 0.02, ms: 800 },
  { at: at(5000), id: "openrouter", role: "speak", ok: true, chars: 120, usd: null, fallback: true, ms: 1300 },
]);

describe("speechView", () => {
  test("health: 7-day record across roles and this month's use", () => {
    const v = speechView(cfg(undefined), keyed, ROWS, NOW);
    const openai = v.providers.find((p) => p.id === "openai")!;
    expect(openai.health).toEqual({
      lastOkAt: at(DAY), lastFail: { at: at(2 * DAY), cls: "server" }, p50Ms: 600, calls7d: 3, okRate7d: 2 / 3,
      month: { usd: 0.03, listenSec: 90, speakChars: 0, unpriced: 0 },
    });
    expect(v.providers.find((p) => p.id === "openrouter")!.health.month).toEqual({ usd: 0, listenSec: 0, speakChars: 120, unpriced: 1 });
    expect(v.providers.find((p) => p.id === "server")!.health).toMatchObject({ calls7d: 0, okRate7d: null, p50Ms: null, lastOkAt: null });
    expect(v.monthUsd).toBeCloseTo(0.03);
  });

  test("last carries the provider, fallback and ms of each role's newest success", () => {
    const v = speechView(cfg(undefined), keyed, ROWS, NOW);
    expect(v.last).toEqual({ listen: { id: "openai", at: at(DAY), fallback: false, ms: 800, model: null }, speak: { id: "openrouter", at: at(5000), fallback: true, ms: 1300, model: null } });
    expect(speechView(cfg(undefined), keyed, [], NOW).last).toEqual({ listen: null, speak: null });
  });

  test("auto on: places follow the automatic order and the saved order is reported apart", () => {
    const v = speechView(cfg({ speak: ["openrouter"] }), keyed, [], NOW);
    expect(v.auto).toBe(true);
    expect(v.saved).toEqual({ listen: ["openrouter", "openai"], speak: ["openrouter"] });
    expect(v.providers.map((p) => [p.id, p.speak])).toEqual([["openai", 2], ["openrouter", 1], ["server", 0]]); // shown as OpenAI, OpenRouter, Custom
  });

  test("auto on: a speech server failing 3 of 3 calls goes after OpenRouter", () => {
    const down = marked([1, 2, 3].map((i) => ({ at: at(i * 1000), id: "server", role: "speak", ok: false, cls: "network", usd: null })));
    expect(speechView(cfg(undefined), keyed, down, NOW).providers.find((p) => p.id === "openrouter")!.speak).toBe(0);
    expect(speechView(cfg({ auto: false }), keyed, down, NOW).providers.find((p) => p.id === "openrouter")!.speak).toBe(1);
  });

  test("Settings tries count in the month per role, never in status, health or last; last carries the model", () => {
    const rows = marked([
      { at: at(3000), id: "openai", role: "listen", ok: true, seconds: 4, usd: 0.001, model: "whisper-large-v3-turbo" },
      { at: at(2000), id: "openai", role: "listen", ok: false, cls: "auth", usd: null, try: true },
      { at: at(1000), id: "openrouter", role: "speak", ok: true, chars: 50, usd: 0.00075, try: true, model: "microsoft/mai-voice-2.1-flash" },
    ]);
    const v = speechView(cfg(undefined), keyed, rows, NOW);
    expect(v.providers.find((p) => p.id === "openai")!).toMatchObject({ status: "ready", health: { calls7d: 1 } });
    expect(v.last).toEqual({ listen: { id: "openai", at: at(3000), fallback: false, ms: null, model: "whisper-large-v3-turbo" }, speak: null });
    expect(v.monthByRole).toEqual({ listen: { usd: 0.001, seconds: 4 }, speak: { usd: 0.00075, chars: 50 } });
  });

  test("choice and custom come from the config, absent = automatic", () => {
    const v = speechView(cfg({ primary: { listen: "openrouter" }, models: { listen: { openai: "whisper-1" } }, customOpen: true }), keyed, [], NOW);
    expect(v.choice!.listen).toEqual({ primary: "openrouter", models: { openai: "whisper-1" }, voices: {} });
    expect(v.choice!.speak).toMatchObject({ primary: null, models: {} });
    expect(v.custom).toMatchObject({ addressProblem: null, open: true });
  });

  test("an install that used Groq: one notice while nothing else can listen and speak, none once a key covers it, and an offer to remove the old key", () => {
    const key = (...ids: string[]) => (id: string) => (ids.includes(id) ? "print" : null);
    const old = cfg({ primary: { listen: "groq" }, listen: ["groq"] });
    expect(speechView(old, key(), [], NOW).notice).toBe("Groq is no longer supported. Add an OpenAI or OpenRouter key.");
    expect(speechView(cfg(undefined), key("server"), [], NOW, true)).toMatchObject({ notice: RETIRED_NOTICE, retired: { id: "groq", name: "Groq" } }); // Custom speaks, nothing listens
    expect(speechView(old, key("openrouter"), [], NOW, true)).toMatchObject({ notice: null, retired: { id: "groq" }, listenReady: true, speakReady: true });
    expect(speechView(cfg(undefined), key(), [], NOW)).toMatchObject({ notice: null, retired: null });
  });

  test("usage of a retired provider keeps its spend in the month and is never the last one used", () => {
    const rows = [{ at: at(1000), id: "groq", role: "listen", ok: true, seconds: 9, usd: 0.5 }] as unknown as UsageRow[];
    expect(speechView(cfg(undefined), keyed, rows, NOW)).toMatchObject({ monthUsd: 0.5, last: { listen: null, speak: null } });
  });

  test("each provider's address: the default, the owner's own, or why it can't be used", () => {
    const address = (speech: unknown) => speechView(cfg(speech), keyed, [], NOW).providers.find((p) => p.id === "openai")!.address;
    const defaultUrl = "https://api.openai.com/v1";
    expect(address(undefined)).toEqual({ baseUrl: defaultUrl, defaultUrl, problem: null });
    expect(address({ baseUrls: { openai: "http://localhost:9/v1/" } })).toEqual({ baseUrl: "http://localhost:9/v1", defaultUrl, problem: null });
    expect(address({ baseUrls: { openai: "http://user:pw@localhost:9" } })).toMatchObject({ baseUrl: "", problem: expect.any(String) });
  });
});
