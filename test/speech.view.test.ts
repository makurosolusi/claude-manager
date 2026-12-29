import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { fakeFiles, oldConfig } from "./fixtures/speech/engine.fixture.ts";

const NOW = new Date(2026, 11, 21, 12).getTime(); // local time: the month starts on the 1st, local
const DAY = 86_400_000;
const cfg = { ownerLanguage: "Indonesian" } as unknown as Config;
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const files = fakeFiles();
const view = (rows: UsageRow[], c = cfg) => speechView(c, rows, NOW, files);
const row = (agoMs: number, o: Partial<UsageRow>): UsageRow => ({ at: at(agoMs), id: "local", role: "listen", ok: true, usd: 0, ...o });
const ROWS: UsageRow[] = [
  row(21 * DAY, { seconds: 600, ms: 300 }), // last month
  row(3 * DAY, { seconds: 60, ms: 400 }),
  row(2 * DAY, { ok: false, cls: "server" }),
  row(DAY, { seconds: 30, ms: 800 }),
  row(5000, { role: "speak", chars: 120, ms: 1300 }),
];

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

describe("speechView", () => {
  test("one entry, this computer, whatever an older version saved", () => {
    for (const c of [cfg, oldConfig()]) {
      const v = view([], c);
      expect(v.providers).toMatchObject([{ id: "local", name: "This computer", can: ["listen", "speak"], listen: 0, speak: 0, status: "ready", free: true }]);
      expect(v).toMatchObject({ cant: { listen: null, speak: null }, listenReady: true, speakReady: true, live: { source: "local", onlyHere: "ready" } });
    }
  });

  test("health: 7-day record across roles and this month's use", () => {
    expect(view(ROWS).providers[0]!.health).toEqual({
      lastOkAt: at(5000), lastFail: { at: at(2 * DAY), cls: "server" }, p50Ms: 800, calls7d: 4, okRate7d: 3 / 4, month: { usd: 0, listenSec: 90, speakChars: 120, unpriced: 0 },
    });
    expect(view([]).providers[0]!.health).toMatchObject({ calls7d: 0, okRate7d: null, p50Ms: null, lastOkAt: null });
  });

  test("last carries each role's newest success; tries in Settings and other services count in neither", () => {
    const more = [row(3000, { try: true, ms: 1 }), { ...row(2000, {}), id: "openai" as const, usd: 0.5 }, { ...row(1000, {}), id: "groq" } as unknown as UsageRow];
    const v = view([...ROWS, ...more]);
    expect(v.last).toEqual({ listen: { id: "local", at: at(DAY), fallback: false, ms: 800, model: null }, speak: { id: "local", at: at(5000), fallback: false, ms: 1300, model: null } });
    expect(v.providers[0]!.health.calls7d).toBe(4);
    expect(view([]).last).toEqual({ listen: null, speak: null });
  });

  test("down while the newest call failed and the pause is not over", () => {
    const until = new Date(NOW + 60_000).toISOString();
    expect(view([row(1000, { ok: false, cls: "server", until })]).providers[0]).toMatchObject({ status: "down", until });
    expect(view([row(1000, { ok: false, cls: "server", until }), row(500, {})]).providers[0]).toMatchObject({ status: "ready", until: null });
  });

  test("why it can't: the language for listening alone, the machine for both", () => {
    const fr = view([], { ownerLanguage: "French" } as unknown as Config);
    expect(fr).toMatchObject({ cant: { listen: "language", speak: null }, listenReady: false, speakReady: true });
    process.env.CM_LOCAL_SPEECH = "off";
    expect(view([])).toMatchObject({ cant: { listen: "machine", speak: "machine" }, providers: [], listenReady: false, speakReady: false });
  });

  test("a tab from before still gets every field, with neutral values", () => {
    expect(view(ROWS, oldConfig())).toMatchObject({
      auto: true, saved: { listen: ["local"], speak: ["local"] }, notice: null, retired: null, monthUsd: 0, custom: { baseUrl: "", addressProblem: null, open: false },
      choice: { listen: { primary: "local", models: {}, voices: {} }, speak: { primary: "local", models: {}, voices: { local: "F3" } } }, monthByRole: { listen: { usd: 0, seconds: 90 }, speak: { usd: 0, chars: 120 } },
    });
  });
});
