import { describe, expect, test } from "bun:test";
import { capKey, fileCapsStore, type CapsState } from "../src/host/connection.caps.ts";
import { entryFp } from "../src/claude/connection.fingerprint.ts";
import { centralView, entryPrice, entryView, entryVision, viewOfLoaded } from "../src/claude/connections.view.ts";
import type { ConnEntry, ConnList, ConnQuotaRecord } from "../src/claude/connections.types.ts";
import type { Rates } from "../src/ingest/pricing.service.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only fixtures; the token below must never appear in any output
const SECRET = "sk-test-SECRET-token-value-1234567890";
const token = (o: Partial<ConnEntry> = {}): ConnEntry => ({
  id: "a", name: "Proxy A", kind: "token", baseUrl: "https://proxy.example.test/v1", token: SECRET, tokenSetAt: "2026-12-01T00:00:00Z", ...o,
});
const login = (): ConnEntry => ({ id: "l", name: "Claude login", kind: "login", tokenSetAt: "2026-12-01T00:00:00Z" });
const mapped = (opus: string, o: Partial<ConnEntry> = {}): ConnEntry => token({ models: { opus, sonnet: opus, haiku: opus }, ...o });
const empty: CapsState = { version: 1, caps: {} };
const stored = (e: ConnEntry, vision: boolean | null): CapsState => ({
  version: 1, caps: { [capKey(e, entryFp(e), "opus", e.models?.opus ?? null)]: { vision, at: 1 } },
});
const usedBy = { host: false, managers: [], workers: [] };
const health = { status: "ok" as const, until: null, reason: null };
const rates = (input: number, output: number): Rates => ({ inputTokens: input, outputTokens: output, promptCacheWriteTokens: input, promptCacheWrite1hTokens: input, promptCacheReadTokens: 0 });

describe("quota per entry", () => {
  test("shown from usage readings only; numbers from a refusal alone look as before", () => {
    const q = { used: 3_280_000, limit: 4_000_000, inFlight: 0, resetsAt: null, at: "2026-12-25T07:05:00.000Z", fp: entryFp(token())! };
    const view = (quota: ConnQuotaRecord | null) => entryView(token(), health, null, usedBy, new Date(), null, {}, quota).quota;
    expect(view(null)).toBe("unknown");
    expect(view(q)).toBe("unknown");
    expect(view({ ...q, readings: [{ at: 1, used: 3_280_000 }] })).toEqual({ usedPct: 82, left: 720_000, limit: 4_000_000, at: q.at });
  });
});

describe("central account per route", () => {
  test("shown for token entries of the route, only for windows that have not reset", () => {
    const at = "2026-12-25T07:05:00.000Z";
    const e = token({ baseUrl: "https://proxy.example.test/v1" });
    const state = { version: 1 as const, entries: {}, central: { "https://proxy.example.test": { fiveHour: { pct: 82.5, resetsAt: "2026-12-25T09:00:00.000Z", at }, sevenDay: { pct: 40, resetsAt: null, at } } } };
    const now = Date.parse(at);
    expect(centralView(e, state, now)).toEqual({ fiveHour: 82, sevenDay: 40 });
    expect(centralView(e, state, now + 3 * 3_600_000)).toEqual({ sevenDay: 40 });
    expect(centralView(e, state, now + 8 * 24 * 3_600_000)).toBeUndefined();
    expect(centralView(token({ baseUrl: "https://other.example.test" }), state, now)).toBeUndefined();
    expect(centralView(login(), state, now)).toBeUndefined();
  });
});

describe("vision fact per entry", () => {
  test("login and api.anthropic.com read images; other proxies are unknown until a stored cap says otherwise", () => {
    expect(entryVision(login(), empty)).toBe(true);
    expect(entryVision(token({ baseUrl: "https://api.anthropic.com/v1" }), empty)).toBe(true);
    expect(entryVision(mapped("gpt-6.2-sol"), empty)).toBeNull();
    expect(entryVision(mapped("deepseek-v4"), stored(mapped("deepseek-v4"), false))).toBe(false);
    expect(entryVision(mapped("deepseek-v4"), stored(mapped("deepseek-v4"), true))).toBe(true);
    expect(entryVision(mapped("deepseek-v4"), stored(mapped("deepseek-v4"), null))).toBeNull();
  });

  test("a new token or model map gives a new cap key, so an old answer no longer applies", () => {
    const old = mapped("deepseek-v4");
    const caps = stored(old, false);
    expect(entryVision(old, caps)).toBe(false);
    expect(entryVision(mapped("deepseek-v4", { token: "sk-test-other-token-1234567890" }), caps)).toBeNull();
    expect(entryVision(mapped("deepseek-r2"), caps)).toBeNull();
  });
});

describe("estimated price per entry", () => {
  test("mapped non-Claude heavy-work model gives input/output USD per 1M tokens from the provider family", () => {
    expect(entryPrice(mapped("gpt-6.2-sol"))).toEqual({ input: 1.25, output: 10 });
    expect(entryPrice(mapped("deepseek-v4"))).toEqual({ input: 0.28, output: 0.42 });
    expect(entryPrice(mapped("gpt-5.4-mini"))).toEqual({ input: 0.25, output: 2 });
  });

  test("login, unmapped, Claude and unknown models have no price", () => {
    expect(entryPrice(login())).toBeNull();
    expect(entryPrice(token())).toBeNull();
    expect(entryPrice(mapped("claude-sonnet-5"))).toBeNull();
    expect(entryPrice(mapped("mystery-1"))).toBeNull();
  });

  test("the rate lookup is injectable", () => {
    const seen: string[] = [];
    const price = entryPrice(mapped("custom-1"), (m) => (seen.push(m), rates(2, 3)));
    expect(price).toEqual({ input: 2, output: 3 });
    expect(seen).toEqual(["custom-1"]);
  });
});

describe("entry view facts", () => {
  test("entryView carries vision and price, and never the token", () => {
    const e = mapped("deepseek-v4");
    const v = entryView(e, health, null, usedBy, new Date("2026-12-20T00:00:00Z"), null, { caps: stored(e, false) });
    expect(v.vision).toBe(false);
    expect(v.price).toEqual({ input: 0.28, output: 0.42 });
    expect(JSON.stringify(v)).not.toContain(SECRET);
    const l = entryView(login(), health, null, usedBy, new Date("2026-12-20T00:00:00Z"));
    expect(l).toMatchObject({ vision: true, price: null });
  });

  test("viewOfLoaded uses injected caps and rates; no caps file is read", () => {
    const e = mapped("gpt-6.2-sol");
    const list: ConnList = { version: 2, mode: "auto", setAt: "2026-12-01T00:00:00Z", source: "ui", entries: [e, login()] };
    const v = viewOfLoaded({ list, text: "{}", etag: "e1" }, null, null, new Date("2026-12-20T00:00:00Z"), {
      caps: stored(e, false),
      estimate: (m) => (m === "gpt-6.2-sol" ? rates(9, 10) : undefined),
    });
    expect(v.entries.map((x) => [x.id, x.vision, x.price])).toEqual([["a", false, { input: 9, output: 10 }], ["l", true, null]]);
    expect(JSON.stringify(v)).not.toContain(SECRET);
  });

  test("viewOfLoaded reads caps from <hostDir>/connection.caps.json when none are injected", () => {
    const e = mapped("deepseek-v4");
    fileCapsStore().save(stored(e, false));
    const list: ConnList = { version: 2, mode: "auto", setAt: "2026-12-01T00:00:00Z", source: "ui", entries: [e] };
    const v = viewOfLoaded({ list, text: "{}", etag: "e1" }, null, null, new Date("2026-12-20T00:00:00Z"));
    expect(v.entries[0]).toMatchObject({ vision: false, price: { input: 0.28, output: 0.42 } });
  });
});
