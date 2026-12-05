import { describe, expect, test } from "bun:test";
import { asPublishError, isApiCode, marketAuthed, MarketApiError, retryAfterSec } from "../src/market/market.post.ts";
import { MarketError } from "../src/market/market.types.ts";
import { fakeMarket, json, MARKET_URL } from "./market.fixture.ts";
import { TOKEN } from "./market.publish.fixture.ts";

describe("marketAuthed", () => {
  test("POSTs JSON with a Bearer token and parses the answer", async () => {
    const fake = fakeMarket();
    fake.override["POST /v1/agents"] = json({ id: "ana/x" }, { status: 201 });
    expect(await marketAuthed(MARKET_URL, "/v1/agents", { token: TOKEN, body: { slug: "x" }, deps: { fetchFn: fake.fetchFn } })).toEqual({ status: 201, json: { id: "ana/x" } });
    const call = fake.calls[0]!;
    expect(call.key).toBe("POST /v1/agents");
    expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(call.body!)).toEqual({ slug: "x" });
  });

  test("a redirect is refused, never followed with the token", async () => {
    const fake = fakeMarket();
    fake.override["POST /v1/agents"] = new Response(null, { status: 307, headers: { location: "https://market.example.com/v2/agents" } });
    const err = await marketAuthed(MARKET_URL, "/v1/agents", { token: TOKEN, body: {}, deps: { fetchFn: fake.fetchFn } }).catch((e) => e);
    expect(err).toBeInstanceOf(MarketError);
    expect((err as MarketError).code).toBe("redirect");
    expect(fake.calls).toHaveLength(1);
  });

  test("an error body becomes apiCode, field and Retry-After; the message names host, path and status", async () => {
    const fake = fakeMarket();
    fake.override["POST /v1/agents"] = json({ error: { code: "slug_taken", message: 'you already have an agent "x"', field: "slug" } }, { status: 409 });
    fake.override["POST /v1/packs"] = json({ error: { code: "rate_limited", message: "Rate limit" } }, { status: 429, headers: { "Retry-After": "180" } });
    const deps = { fetchFn: fake.fetchFn };
    const taken = await marketAuthed(MARKET_URL, "/v1/agents", { token: TOKEN, body: {}, deps }).catch((e) => e);
    expect(isApiCode(taken, "slug_taken")).toBe(true);
    expect(taken).toMatchObject({ status: 409, field: "slug", message: 'POST market.example.com/v1/agents: HTTP 409 slug_taken: you already have an agent "x"' });
    const limited = (await marketAuthed(MARKET_URL, "/v1/packs", { token: TOKEN, body: {}, deps }).catch((e) => e)) as MarketApiError;
    expect([limited.status, limited.retryAfterSec]).toEqual([429, 180]);
  });

  test("a non-JSON error page still reports the status; an empty 204 is undefined", async () => {
    const fake = fakeMarket();
    fake.override["POST /v1/agents"] = new Response("<html>bad gateway</html>", { status: 502 });
    fake.override["PATCH /v1/agents/ana/x"] = new Response(null, { status: 204 });
    const deps = { fetchFn: fake.fetchFn };
    const err = (await marketAuthed(MARKET_URL, "/v1/agents", { token: TOKEN, body: {}, deps }).catch((e) => e)) as MarketApiError;
    expect([err.status, err.apiCode, err.message]).toEqual([502, undefined, "POST market.example.com/v1/agents: HTTP 502"]);
    expect(await marketAuthed(MARKET_URL, "/v1/agents/ana/x", { token: TOKEN, method: "PATCH", body: {}, deps })).toEqual({ status: 204, json: undefined });
  });

  test("a network failure is a MarketError without the token", async () => {
    const fake = fakeMarket();
    fake.override["GET /v1/me"] = () => { throw new TypeError("connection refused"); };
    const err = (await marketAuthed(MARKET_URL, "/v1/me", { token: TOKEN, deps: { fetchFn: fake.fetchFn } }).catch((e) => e)) as MarketError;
    expect([err.code, err.message.includes(TOKEN)]).toEqual(["network", false]);
  });

  test("publish errors: a refused token and a rate limit keep their codes; market codes get a local code and a hint", () => {
    const e = (status: number, code?: string) => asPublishError(new MarketApiError("POST m/v1/x: HTTP", status, code, undefined, status === 429 ? 60 : undefined), "publish x") as { code?: string; reason: string; message: string };
    expect(e(401, "unauthorized")).toMatchObject({ code: "token-refused", reason: "invalid" });
    expect(e(403, "insufficient_scope")).toMatchObject({ code: "token-refused" });
    expect(e(429)).toMatchObject({ code: "rate-limited", message: expect.stringContaining("try again in 60s") });
    expect(e(409, "slug_reserved")).toMatchObject({ code: "slug-reserved", reason: "conflict", message: expect.stringContaining("choose another name") });
    expect(e(409, "version_not_higher")).toMatchObject({ code: "version-not-higher" });
    expect(e(400, "bad_field")).toMatchObject({ code: "bad_field", reason: "invalid" });
    const plain = new Error("x");
    expect(asPublishError(plain, "w")).toBe(plain);
  });

  test("Retry-After as seconds or a date", () => {
    expect(retryAfterSec("60")).toBe(60);
    expect(retryAfterSec(new Date(Date.UTC(2026, 0, 1, 0, 1)).toUTCString(), Date.UTC(2026, 0, 1))).toBe(60);
    expect(retryAfterSec(null)).toBeUndefined();
    expect(retryAfterSec("soon")).toBeUndefined();
  });
});
