import { describe, expect, test } from "bun:test";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { readJsonCapped, retryAfterSeconds, SpeechCallError, speechCall } from "../src/speech/speech.http.ts";

const setup = () => {
  const clock = { t: 1_000_000 };
  return { clock, h: new SpeechHealth(() => clock.t) };
};

describe("cooldowns", () => {
  test("rate: retry-after clamped to 30 s .. 24 h", () => {
    const { clock, h } = setup();
    expect(h.fail("local", "rate", { retryAfterS: 5 })).toBe(clock.t + 30_000);
    expect(h.fail("local", "rate", { retryAfterS: 999_999 })).toBe(clock.t + 86_400_000);
    expect(h.fail("local", "rate", { retryAfterS: 120 })).toBe(clock.t + 120_000);
  });

  test("rate without retry-after: 60 s doubling per strike, at most 30 min; a success resets", () => {
    const { clock, h } = setup();
    const waits = Array.from({ length: 7 }, () => (h.fail("local", "rate")! - clock.t) / 1000);
    expect(waits).toEqual([60, 120, 240, 480, 960, 1800, 1800]);
    h.ok("local");
    expect(h.view("local", "k")).toEqual({ status: "ready", until: null });
    expect(h.fail("local", "rate")! - clock.t).toBe(60_000);
  });

  test("billing cools 1 h; input never cools", () => {
    const { clock, h } = setup();
    expect(h.fail("local", "input")).toBeNull();
    expect(h.view("local", "k").status).toBe("ready");
    expect(h.fail("local", "billing")).toBe(clock.t + 3_600_000);
    expect(h.view("local", "k").status).toBe("limit");
  });

  test("server, network, timeout: the first moves on, the second in a row cools 5 min as down", () => {
    const { clock, h } = setup();
    expect(h.fail("local", "server")).toBeNull();
    expect(h.view("local", "k").status).toBe("ready");
    expect(h.fail("local", "timeout")).toBe(clock.t + 300_000);
    expect(h.view("local", "k")).toEqual({ status: "down", until: clock.t + 300_000 });
    clock.t += 300_001;
    expect(h.view("local", "k").status).toBe("ready");
  });

  test("auth: refused until a call succeeds, only for a caller that names no access", () => {
    const { h } = setup();
    expect(h.fail("local", "auth")).toBeNull();
    expect([h.view("local", "").status, h.view("local", "k").status, h.view("local", null).status]).toEqual(["refused", "ready", "needs-key"]);
    h.ok("local");
    expect(h.view("local", "").status).toBe("ready");
  });
});

describe("http mapping", () => {
  test("status classes", async () => {
    const cls = async (status: number) => {
      const fake = (async () => new Response(null, { status })) as unknown as typeof fetch;
      return speechCall("http://127.0.0.1:9/x", { method: "GET" }, "", { fetch: fake }).then(() => null, (e: SpeechCallError) => e.cls);
    };
    expect(await Promise.all([200, 401, 403, 402, 429, 400, 413, 415, 422, 500, 503, 302, 404].map(cls))).toEqual([null, "auth", "auth", "billing", "rate", "input", "input", "input", "input", "server", "server", "server", "server"]);
  });
  test("retry-after in seconds or as a date", () => {
    expect(retryAfterSeconds("120", 0)).toBe(120);
    expect(retryAfterSeconds(new Date(90_000).toUTCString(), 0)).toBe(90);
    expect(retryAfterSeconds(null, 0)).toBeNull();
    expect(retryAfterSeconds("soon", 0)).toBeNull();
  });
});

describe("speechCall", () => {
  test("a redirect is refused, not followed", async () => {
    let init: RequestInit | undefined;
    const fake = (async (_u: string, i: RequestInit) => { init = i; return new Response("moved", { status: 302, headers: { location: "http://127.0.0.1:1/x" } }); }) as unknown as typeof fetch;
    const err = await speechCall("http://127.0.0.1:9/x", { method: "GET" }, "k-secret-key-123", { fetch: fake }).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(SpeechCallError);
    expect(err.cls).toBe("server");
    expect(err.message).toBe("redirected (302)");
    expect(init?.redirect).toBe("manual");
  });

  test("readJsonCapped reads small JSON, refuses a body over the cap and junk", async () => {
    expect(await readJsonCapped(new Response('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJsonCapped(new Response(JSON.stringify({ pad: "x".repeat(50) })), 20)).toBeNull();
    expect(await readJsonCapped(new Response("not json"))).toBeNull();
  });
});
