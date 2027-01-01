import { describe, expect, spyOn, test } from "bun:test";
import { fetchUsage, paceOf, parseUsage, runsOutAt } from "../src/claude/connection.quota.ts";
import { shortTokens } from "../src/claude/connection.tokens.ts";
import { tokenEntry } from "./connection.port.fixture.ts";

const KEY = "sk-test-quota-KEY-0001"; // test-only
const entry = tokenEntry("a", KEY, { baseUrl: "https://proxy.example.test/v1/" });
const MIN = 60_000;

function server(res: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => (calls.push({ url, init }), res())) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const window5 = { utilization: 82, resets_at: "2026-12-25T07:20:00.000Z" };
/** The proxy's answer as its source gives it. */
const answer = (o: Record<string, unknown> = {}) => ({
  used: 1, limit: 10, remaining: 9, reset_in_seconds: 60, reset_at: "2026-12-25T07:00:00.000Z", upstream: null, ...o,
});
const unknown = { fiveHour: null, sevenDay: null };

describe("parseUsage", () => {
  test("reads the token quota and the central account's windows", () => {
    expect(parseUsage(answer({ upstream: { five_hour: window5, seven_day: { utilization: 0.9, resets_at: "not a date" } } }))).toEqual({
      quota: { used: 1, limit: 10 },
      central: { fiveHour: { pct: 82, resetsAt: window5.resets_at }, sevenDay: { pct: 0.9, resetsAt: null } }, // percent, not a fraction
    });
  });

  test("unlimited is no quota; upstream or a window that is null is unknown, never 0", () => {
    const free = { limit: "unlimited", remaining: "unlimited" };
    expect(parseUsage(answer(free))).toEqual({ quota: "unlimited", central: unknown });
    expect(parseUsage(answer({ ...free, upstream: { five_hour: null, seven_day: window5 } }))!.central).toEqual({ fiveHour: null, sevenDay: { pct: 82, resetsAt: window5.resets_at } });
  });

  test("a utilization a little over 100 reads as 100; further out or not a number is unknown", () => {
    const five = (utilization: unknown) => parseUsage(answer({ upstream: { five_hour: { utilization }, seven_day: null } }))!.central.fiveHour;
    expect(five(104)).toEqual({ pct: 100, resetsAt: null });
    for (const bad of [-1, 111, Number.NaN, Infinity, "82", null, undefined]) expect(five(bad)).toBeNull();
  });

  test("a wrong type, an absurd number, limit 0 or a missing field leaves the quota unknown", () => {
    for (const o of [{ used: "1" }, { used: -1 }, { used: 1e300 }, { used: undefined }, { limit: 0 }, { limit: -5 }, { limit: "10" }, { limit: undefined }, { remaining: undefined }, { remaining: -1 }, { limit: "unlimited" }]) {
      expect([o, parseUsage(answer(o))]).toEqual([o, null]);
    }
    for (const body of [null, {}, [1], "x", 5]) expect(parseUsage(body)).toBeNull();
  });
});

describe("fetchUsage", () => {
  test("the key goes only into x-api-key, to the entry's own host, and redirects are not followed", async () => {
    const s = server(json(answer()));
    expect(await fetchUsage(entry, { fetch: s.fetch })).toEqual({ usage: { quota: { used: 1, limit: 10 }, central: unknown } });
    const [c] = s.calls;
    expect(c!.url).toBe("https://proxy.example.test/v1/usage");
    expect(c!.init.headers).toEqual({ "x-api-key": KEY });
    expect(c!.init.redirect).toBe("manual");
    expect(c!.init.signal).toBeDefined();
  });

  test("unsupported: a redirect, a 4xx, an unknown body, a huge one, and numbers that make no sense", async () => {
    const bad: (() => Response)[] = [
      () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.test/" } }),
      json({}, 404),
      json({ other: 1 }),
      () => new Response("<html>"),
      json(answer({ pad: "x".repeat(70_000) })),
      json(answer({ limit: 0 })),
      () => new Response('{"used":1,"limit":1e999,"remaining":1}'),
    ];
    for (const res of bad) {
      const s = server(res);
      expect(await fetchUsage(entry, { fetch: s.fetch })).toBe("unsupported");
      expect(s.calls).toHaveLength(1);
    }
  });

  test("a body that is cut, timed out or aborted is asked again", async () => {
    for (const cause of [new Error("socket closed"), new DOMException("timed out", "TimeoutError"), new DOMException("aborted", "AbortError")]) {
      let sent = false;
      const body = () => new ReadableStream<Uint8Array>({
        pull: (c) => (sent ? c.error(cause) : ((sent = true), c.enqueue(new TextEncoder().encode('{"used":1,')))),
      });
      expect(await fetchUsage(entry, { fetch: server(() => new Response(body())).fetch })).toBe("retry");
    }
  });

  test("401 is an invalid key; 403 is a paused token, told apart so it is asked sooner", async () => {
    expect(await fetchUsage(entry, { fetch: server(json({}, 401)).fetch })).toBe("unsupported");
    expect(await fetchUsage(entry, { fetch: server(json({}, 403)).fetch })).toBe("paused");
  });

  test("a 5xx, a 429 or no network is asked again, and nothing with the key is logged", async () => {
    const logs = [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")];
    const down = (async () => { throw new Error(`connect failed with ${KEY}`); }) as unknown as typeof fetch;
    expect(await fetchUsage(entry, { fetch: server(json({}, 503)).fetch })).toBe("retry");
    expect(await fetchUsage(entry, { fetch: server(json({}, 429)).fetch })).toBe("retry");
    expect(await fetchUsage(entry, { fetch: down })).toBe("retry");
    for (const l of logs) {
      expect(l).not.toHaveBeenCalled();
      l.mockRestore();
    }
  });
});

describe("runsOutAt", () => {
  const readings = [0, 15, 30].map((m, i) => ({ at: m * MIN, used: 100 + i * 100 }));

  test("forecasts from three readings over half an hour", () => {
    // 200 tokens in 30 min, 700 left after the last one
    expect(runsOutAt(readings, 1_000, 30 * MIN)).toBe(30 * MIN + 105 * MIN);
  });

  test("says nothing with too few, too close, not growing or far off", () => {
    expect(runsOutAt(readings.slice(0, 2), 1_000, 30 * MIN)).toBeNull();
    expect(runsOutAt(readings.map((r) => ({ ...r, at: r.at / 2 })), 1_000, 15 * MIN)).toBeNull();
    expect(runsOutAt(readings.map((r) => ({ ...r, used: 100 })), 1_000, 30 * MIN)).toBeNull();
    expect(runsOutAt(readings, 1_000_000, 30 * MIN)).toBeNull();
  });
});

describe("paceOf", () => {
  const at = (min: number, used: number) => ({ at: min * MIN, used });

  test("tokens per hour over the readings and the latest one", () => {
    expect(paceOf([at(0, 1_000_000), at(5, 1_100_000)], at(10, 1_200_000), 10 * MIN)).toBe(1_200_000);
    // only the last 60 minutes
    expect(paceOf([at(0, 0), at(70, 500)], at(100, 800), 100 * MIN)).toBe(600);
  });

  test("null under five minutes, 0 without growth, and after a reset only what came after it", () => {
    expect(paceOf([], at(10, 100), 10 * MIN)).toBeNull();
    expect(paceOf([at(6, 100)], at(10, 200), 10 * MIN)).toBeNull();
    expect(paceOf([at(0, 100)], at(10, 100), 10 * MIN)).toBe(0);
    expect(paceOf([at(0, 9_000_000)], at(10, 100_000), 10 * MIN)).toBeNull();
    expect(paceOf([at(0, 9_000_000), at(5, 100_000)], at(15, 200_000), 15 * MIN)).toBe(600_000);
  });
});

test("token counts read as the owner says them", () => {
  expect([shortTokens(800_000, "id"), shortTokens(1_200_000, "id"), shortTokens(720_000, "en"), shortTokens(999_900, "en"), shortTokens(12, "en")]).toEqual(["800 rb", "1,2 jt", "720k", "1M", "12"]);
});
