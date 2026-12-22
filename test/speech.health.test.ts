import { describe, expect, test } from "bun:test";
import { keyPrint, SpeechHealth } from "../src/speech/speech.health.ts";
import { classOf, readJsonCapped, retryAfterSeconds, SpeechCallError, speechCall } from "../src/speech/speech.http.ts";

const setup = () => {
  const clock = { t: 1_000_000 };
  return { clock, h: new SpeechHealth(() => clock.t) };
};

describe("cooldowns", () => {
  test("rate: retry-after clamped to 30 s .. 24 h", () => {
    const { clock, h } = setup();
    expect(h.fail("openai", "rate", { retryAfterS: 5 })).toBe(clock.t + 30_000);
    expect(h.fail("openai", "rate", { retryAfterS: 999_999 })).toBe(clock.t + 86_400_000);
    expect(h.fail("openai", "rate", { retryAfterS: 120 })).toBe(clock.t + 120_000);
  });

  test("rate without retry-after: 60 s doubling per strike, at most 30 min; a success resets", () => {
    const { clock, h } = setup();
    const waits = Array.from({ length: 7 }, () => (h.fail("openai", "rate")! - clock.t) / 1000);
    expect(waits).toEqual([60, 120, 240, 480, 960, 1800, 1800]);
    h.ok("openai");
    expect(h.fail("openai", "rate")! - clock.t).toBe(60_000);
  });

  test("billing cools 1 h; input never cools", () => {
    const { clock, h } = setup();
    expect(h.fail("openrouter", "billing")).toBe(clock.t + 3_600_000);
    expect(h.view("openrouter", "k").status).toBe("limit");
    expect(h.fail("openai", "input")).toBeNull();
    expect(h.view("openai", "k").status).toBe("ready");
  });

  test("server, network, timeout: the first moves on, the second in a row cools 5 min as down", () => {
    const { clock, h } = setup();
    expect(h.fail("openai", "server")).toBeNull();
    expect(h.view("openai", "k").status).toBe("ready");
    expect(h.fail("openai", "timeout")).toBe(clock.t + 300_000);
    expect(h.view("openai", "k")).toEqual({ status: "down", until: clock.t + 300_000 });
    clock.t += 300_001;
    expect(h.view("openai", "k").status).toBe("ready");
  });

  test("auth: refused for the same key only", () => {
    const { h } = setup();
    h.fail("openrouter", "rate", { retryAfterS: 600, keyPrint: "a" }); // a cooldown belongs to its key and address too
    expect([h.view("openrouter", "a").status, h.view("openrouter", "b").status]).toEqual(["limit", "ready"]);
    h.fail("openai", "auth", { keyPrint: keyPrint("old") });
    expect(h.view("openai", keyPrint("old")).status).toBe("refused");
    expect(h.view("openai", keyPrint("new")).status).toBe("ready");
    expect(h.view("openai", null).status).toBe("needs-key");
  });
});

describe("plan", () => {
  const print = (id: string) => (id === "server" ? null : `k-${id}`);
  test("list order, keyed, not refused or cooling", () => {
    const { h } = setup();
    expect(h.plan(["openai", "openrouter"], print)).toEqual(["openai", "openrouter"]);
    expect(h.plan(["openrouter", "openai", "server"], print)).toEqual(["openrouter", "openai"]);
    h.fail("openai", "rate", { retryAfterS: 60 });
    expect(h.plan(["openai", "openrouter"], print)).toEqual(["openrouter"]);
    h.fail("openrouter", "auth", { keyPrint: "k-openrouter" });
    expect(h.plan(["openai", "openrouter"], print)).toEqual(["openai"]); // all cooling: the one that recovers first, once
  });
  test("all cooling: the earliest recovery only; all refused: nothing", () => {
    const { h } = setup();
    h.fail("openai", "billing");
    h.fail("openrouter", "rate", { retryAfterS: 60 });
    expect(h.plan(["openai", "openrouter"], print)).toEqual(["openrouter"]);
    const { h: h2 } = setup();
    h2.fail("openai", "auth", { keyPrint: "k-openai" });
    expect(h2.plan(["openai"], print)).toEqual([]);
  });
  test("firstChanged reports each state once", () => {
    const { h } = setup();
    expect(h.firstChanged("listen", "ready")).toBe(false);
    expect(h.firstChanged("listen", "limit")).toBe(true);
    expect(h.firstChanged("listen", "limit")).toBe(false);
    expect(h.firstChanged("listen", "ready")).toBe(true);
  });
});

describe("http mapping", () => {
  test("status classes", () => {
    expect([200, 401, 403, 402, 429, 400, 413, 415, 422, 500, 503, 302, 404].map(classOf)).toEqual([null, "auth", "auth", "billing", "rate", "input", "input", "input", "input", "server", "server", "server", "server"]);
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
