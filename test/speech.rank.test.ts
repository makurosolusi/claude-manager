import { beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { accessPrint, SPEECH_BASE_DEFAULTS } from "../src/speech/speech.address.ts";
import { cachedStats, noteAccess, noteUsage, type RoleStats, resetStatsCache, statsOf } from "../src/speech/speech.rank.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { appendUsage, usagePath } from "../src/speech/speech.usage.ts";
import { dirname, join } from "node:path";
import { useTempHome } from "./test.home.ts";

useTempHome();
beforeEach(resetStatsCache);

const NOW = Date.UTC(2026, 11, 21, 12);
const DAY = 86_400_000;
const st = (o: Partial<RoleStats> = {}): RoleStats => ({ calls: 0, ok: 0, p50Ms: null, lastOkAt: null, lastFail: null, ...o });
const row = (o: Partial<UsageRow>, agoMs = 1000): UsageRow => ({ at: new Date(NOW - agoMs).toISOString(), id: "openai", role: "listen", ok: true, usd: null, print: "p", ...o });

describe("statsOf", () => {
  test("Settings tries are left out of the record", () => {
    expect(statsOf([row({ try: true }), row({ try: true, ok: false, cls: "auth" }), row({})], "openai", "listen", NOW, "p")).toMatchObject({ calls: 1, ok: 1 });
  });

  test("counts the last 7 days of one provider and role; p50 from ok rows with ms", () => {
    const rows = [
      row({ ms: 900 }, 8 * DAY), // too old
      row({ ms: 400 }), row({ ms: 600 }), row({ ms: 1000 }), row({}),
      row({ ok: false, cls: "rate" }, 500),
      row({ role: "speak", id: "openrouter", ms: 50 }),
      row({ ok: false, cls: "network", print: "old" }, 100), row({ ok: false, cls: "network", print: undefined }, 100), // another address or key, and an older row
    ];
    expect(statsOf(rows, "openai", "listen", NOW, null)).toEqual(st()); // no key saved
    expect(statsOf(rows, "openai", "listen", NOW, "p")).toEqual({ calls: 5, ok: 4, p50Ms: 600, lastOkAt: rows[4]!.at, lastFail: { at: rows[5]!.at, cls: "rate" } });
    expect(statsOf(rows, "openrouter", null, NOW, "p")).toMatchObject({ calls: 1, ok: 1, p50Ms: 50 });
    expect(statsOf(rows, "server", "speak", NOW, "p")).toEqual(st());
  });
});

describe("cache", () => {
  const CFG = {} as Config;
  const KEY = "k".repeat(24); // test-only
  const base = SPEECH_BASE_DEFAULTS.openai;
  const print = accessPrint("openai", KEY, base);

  test("loads the ledger once and is fed by appendUsage; counts nothing until the key in use is noted", async () => {
    const now = Date.now();
    await appendUsage({ at: new Date(now - 1000).toISOString(), id: "openai", role: "listen", ok: true, usd: null, ms: 700, print });
    resetStatsCache();
    noteAccess("openai", KEY, base);
    expect(cachedStats(CFG, now)("openai", "listen")).toBeUndefined(); // the first load is fire-and-forget
    await Bun.sleep(20);
    expect(cachedStats(CFG, now)("openai", "listen")).toMatchObject({ calls: 1, p50Ms: 700 });
    noteUsage({ at: new Date(now).toISOString(), id: "openai", role: "listen", ok: false, cls: "server", usd: null, print }, now);
    expect(cachedStats(CFG, now)("openai", "listen")).toMatchObject({ calls: 2, ok: 1 });
    noteAccess("openai", null, base);
    expect(cachedStats(CFG, now)("openai", "listen")).toBeUndefined();
  });

  test("rows of another ledger file (a test path) are not noted", async () => {
    const now = Date.now();
    noteAccess("openai", KEY, base);
    cachedStats(CFG, now);
    await Bun.sleep(20);
    await appendUsage({ at: new Date(now).toISOString(), id: "openai", role: "speak", ok: true, usd: null, print }, join(dirname(usagePath()), "other.jsonl"));
    expect(cachedStats(CFG, now)("openai", "speak")).toBeUndefined();
  });
});
