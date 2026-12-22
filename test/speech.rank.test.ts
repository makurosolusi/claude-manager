import { beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { accessPrint, SPEECH_BASE_DEFAULTS } from "../src/speech/speech.address.ts";
import { byRank, cachedStats, noteAccess, noteUsage, rankKey, rankOrder, type RoleStats, resetStatsCache, statsOf } from "../src/speech/speech.rank.ts";
import type { SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { appendUsage, usagePath } from "../src/speech/speech.usage.ts";
import { dirname, join } from "node:path";
import { useTempHome } from "./test.home.ts";

useTempHome();
beforeEach(resetStatsCache);

const NOW = Date.UTC(2026, 11, 21, 12);
const DAY = 86_400_000;
const st = (o: Partial<RoleStats> = {}): RoleStats => ({ calls: 0, ok: 0, p50Ms: null, lastOkAt: null, lastFail: null, ...o });
const by = (m: Partial<Record<SpeechProviderId, RoleStats>>) => (id: SpeechProviderId) => m[id];
const row = (o: Partial<UsageRow>, agoMs = 1000): UsageRow => ({ at: new Date(NOW - agoMs).toISOString(), id: "openai", role: "listen", ok: true, usd: null, print: "p", ...o });

describe("rankOrder", () => {
  // Every provider can now do both roles; speechSettings (speech.config.ts) drops Custom listening unless chosen.
  test("no history: the own server first, then the default order (OpenRouter before OpenAI); every provider that can do the role", () => {
    expect(rankOrder("listen", by({}))).toEqual(["server", "openrouter", "openai"]);
    expect(rankOrder("speak", by({}))).toEqual(["server", "openrouter", "openai"]);
  });

  test("two paid providers: the faster one first", () => {
    expect(rankOrder("listen", by({ openrouter: st({ calls: 5, ok: 5, p50Ms: 2400 }), openai: st({ calls: 5, ok: 5, p50Ms: 300 }) }))).toEqual(["server", "openai", "openrouter"]);
  });

  test("unreliable goes last, but only from 3 calls on", () => {
    const failing = (calls: number) => st({ calls, ok: 0 });
    expect(rankOrder("speak", by({ server: failing(2) }))).toEqual(["server", "openrouter", "openai"]);
    expect(rankOrder("speak", by({ server: failing(3) }))).toEqual(["openrouter", "openai", "server"]);
    expect(rankOrder("speak", by({ server: st({ calls: 5, ok: 4 }) }))).toEqual(["server", "openrouter", "openai"]); // 80% is still reliable
  });

  test("a faster paid provider does not beat a free one", () => {
    expect(rankOrder("speak", by({ server: st({ calls: 4, ok: 4, p50Ms: 1600 }), openrouter: st({ calls: 4, ok: 4, p50Ms: 200 }) }))).toEqual(["server", "openrouter", "openai"]);
  });

  test("Settings tries are left out of the record", () => {
    expect(statsOf([row({ try: true }), row({ try: true, ok: false, cls: "auth" }), row({})], "openai", "listen", NOW, "p")).toMatchObject({ calls: 1, ok: 1 });
  });

  test("keys: latency decides within a tier in 500 ms buckets; unknown latency ties; then the default place", () => {
    expect(rankKey("openai", "listen", st({ calls: 4, ok: 1, p50Ms: 1100 }))).toEqual([1, 1, 2, 1]);
    expect(byRank([0, 1, 3, 0], [0, 1, 1, 1])).toBeGreaterThan(0); // slower bucket goes after
    expect(byRank([0, 1, 2, 1], [0, 1, 2, 0])).toBeGreaterThan(0); // same bucket (1000 and 1499 ms): the default place
    expect(byRank([0, 1, null, 0], [0, 1, 1, 1])).toBeLessThan(0); // unknown latency ties: the default place
    expect(byRank([0, 0, 9, 1], [0, 1, 0, 0])).toBeLessThan(0); // tier before latency
    expect(byRank([0, 1, 9, 1], [1, 0, 0, 0])).toBeLessThan(0); // reliability before tier
  });
});

describe("statsOf", () => {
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
