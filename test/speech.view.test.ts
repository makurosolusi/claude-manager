import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";

const NOW = new Date(2026, 11, 21, 12).getTime(); // local time: the month starts on the 1st, local
const DAY = 86_400_000;
const cfg = (speech: unknown) => ({ speech }) as unknown as Config;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const keyed = () => "print";

const ROWS: UsageRow[] = [
  { at: new Date(2026, 10, 30).toISOString(), id: "groq", role: "listen", ok: true, seconds: 600, usd: 1, ms: 300 }, // last month
  { at: at(3 * DAY), id: "groq", role: "listen", ok: true, seconds: 60, usd: 0.01, ms: 400 },
  { at: at(2 * DAY), id: "groq", role: "listen", ok: false, cls: "server", usd: null },
  { at: at(DAY), id: "groq", role: "listen", ok: true, seconds: 30, usd: 0.02, ms: 800 },
  { at: at(5000), id: "openrouter", role: "speak", ok: true, chars: 120, usd: null, fallback: true, ms: 1300 },
];

describe("speechView", () => {
  test("health: 7-day record across roles and this month's use", () => {
    const v = speechView(cfg(undefined), keyed, ROWS, NOW);
    const groq = v.providers.find((p) => p.id === "groq")!;
    expect(groq.free).toBe(true);
    expect(groq.health).toEqual({
      lastOkAt: at(DAY), lastFail: { at: at(2 * DAY), cls: "server" }, p50Ms: 600, calls7d: 3, okRate7d: 2 / 3,
      month: { usd: 0.03, listenSec: 90, speakChars: 0, unpriced: 0 },
    });
    expect(v.providers.find((p) => p.id === "openrouter")!.health.month).toEqual({ usd: 0, listenSec: 0, speakChars: 120, unpriced: 1 });
    expect(v.providers.find((p) => p.id === "server")!.health).toMatchObject({ calls7d: 0, okRate7d: null, p50Ms: null, lastOkAt: null });
    expect(v.monthUsd).toBeCloseTo(0.03);
  });

  test("last carries the provider, fallback and ms of each role's newest success", () => {
    const v = speechView(cfg(undefined), keyed, ROWS, NOW);
    expect(v.last).toEqual({ listen: { id: "groq", at: at(DAY), fallback: false, ms: 800, model: null }, speak: { id: "openrouter", at: at(5000), fallback: true, ms: 1300, model: null } });
    expect(speechView(cfg(undefined), keyed, [], NOW).last).toEqual({ listen: null, speak: null });
  });

  test("auto on: places follow the automatic order and the saved order is reported apart", () => {
    const v = speechView(cfg({ speak: ["openrouter"] }), keyed, [], NOW);
    expect(v.auto).toBe(true);
    expect(v.saved).toEqual({ listen: ["groq", "openrouter"], speak: ["openrouter"] });
    expect(Object.fromEntries(v.providers.map((p) => [p.id, p.speak]))).toEqual({ server: 0, groq: null, openrouter: 1 });
  });

  test("auto on: a speech server failing 3 of 3 calls goes after OpenRouter", () => {
    const down: UsageRow[] = [1, 2, 3].map((i) => ({ at: at(i * 1000), id: "server", role: "speak", ok: false, cls: "network", usd: null }));
    expect(speechView(cfg(undefined), keyed, down, NOW).providers.find((p) => p.id === "openrouter")!.speak).toBe(0);
    expect(speechView(cfg({ auto: false }), keyed, down, NOW).providers.find((p) => p.id === "openrouter")!.speak).toBe(1);
  });

  test("Settings tries count in the month per role, never in status, health or last; last carries the model", () => {
    const rows: UsageRow[] = [
      { at: at(3000), id: "groq", role: "listen", ok: true, seconds: 4, usd: 0.001, model: "whisper-large-v3-turbo" },
      { at: at(2000), id: "groq", role: "listen", ok: false, cls: "auth", usd: null, try: true },
      { at: at(1000), id: "openrouter", role: "speak", ok: true, chars: 50, usd: 0.00075, try: true, model: "microsoft/mai-voice-2.1-flash" },
    ];
    const v = speechView(cfg(undefined), keyed, rows, NOW);
    expect(v.providers.find((p) => p.id === "groq")!).toMatchObject({ status: "ready", health: { calls7d: 1 } });
    expect(v.last).toEqual({ listen: { id: "groq", at: at(3000), fallback: false, ms: null, model: "whisper-large-v3-turbo" }, speak: null });
    expect(v.monthByRole).toEqual({ listen: { usd: 0.001, seconds: 4 }, speak: { usd: 0.00075, chars: 50 } });
  });

  test("choice and custom come from the config, absent = automatic", () => {
    const v = speechView(cfg({ primary: { listen: "openrouter" }, models: { listen: { groq: "whisper-large-v3" } }, customOpen: true }), keyed, [], NOW);
    expect(v.choice!.listen).toEqual({ primary: "openrouter", models: { groq: "whisper-large-v3" }, voices: {} });
    expect(v.choice!.speak).toMatchObject({ primary: null, models: {} });
    expect(v.custom).toMatchObject({ addressProblem: null, open: true });
  });
});
