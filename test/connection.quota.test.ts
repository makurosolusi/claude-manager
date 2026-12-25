import { describe, expect, spyOn, test } from "bun:test";
import { fetchUsage, parseUsage, runsOutAt } from "../src/claude/connection.quota.ts";
import { shortTokens } from "../src/claude/connection.tokens.ts";
import type { ConnUsage } from "../src/claude/connections.types.ts";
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
// test-only parser: the real field names are not known yet
const parse = (body: unknown) => (body as { u?: ConnUsage }).u ?? null;

describe("parseUsage", () => {
  test("knows no field names yet, so every answer is unknown", () => {
    for (const body of [null, {}, { used: 1, limit: 2 }, [1], "x"]) expect(parseUsage(body, 0)).toBeNull();
  });
});

describe("fetchUsage", () => {
  test("the key goes only into x-api-key, to the entry's own host, and redirects are not followed", async () => {
    const s = server(json({ u: { used: 1, limit: 10 } }));
    expect(await fetchUsage(entry, { fetch: s.fetch, parse })).toEqual({ usage: { used: 1, limit: 10 } });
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
      json({ u: { used: 1, limit: 10 }, pad: "x".repeat(70_000) }),
      json({ u: { used: 1, limit: 0 } }),
      json({ u: { used: -1, limit: 10 } }),
      json({ u: { used: "1", limit: 10 } }),
      () => new Response('{"u":{"used":1,"limit":1e999}}'),
    ];
    for (const res of bad) {
      const s = server(res);
      expect(await fetchUsage(entry, { fetch: s.fetch, parse })).toBe("unsupported");
      expect(s.calls).toHaveLength(1);
    }
  });

  test("a body that is cut, timed out or aborted is asked again", async () => {
    for (const cause of [new Error("socket closed"), new DOMException("timed out", "TimeoutError"), new DOMException("aborted", "AbortError")]) {
      let sent = false;
      const body = () => new ReadableStream<Uint8Array>({
        pull: (c) => (sent ? c.error(cause) : ((sent = true), c.enqueue(new TextEncoder().encode('{"u":{"used":1,')))),
      });
      expect(await fetchUsage(entry, { fetch: server(() => new Response(body())).fetch, parse })).toBe("retry");
    }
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

test("token counts read as the owner says them", () => {
  expect([shortTokens(800_000, "id"), shortTokens(1_200_000, "id"), shortTokens(720_000, "en"), shortTokens(999_900, "en"), shortTokens(12, "en")]).toEqual(["800 rb", "1,2 jt", "720k", "1M", "12"]);
});
