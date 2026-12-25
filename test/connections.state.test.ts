import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fingerprint } from "../src/claude/connection.fingerprint.ts";
import { BACKOFF_MS, centralKept, setCentral, getCurrent,healthNow, markFailure, markOk, nextHealth, noteQuota, quotaKept, quotaRead, readState, recordResult, resultNow, setCurrent, setQuotaWarned, statePath } from "../src/claude/connections.state.ts";
import { writeList } from "../src/claude/connection.store.ts";
import type { ConnEntry } from "../src/claude/connections.types.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

useTempHome();
const SECRET = "sk-test-secret-token-abcd"; // test-only
const NOW = new Date("2026-12-12T10:00:00.000Z");
const entry = (token = SECRET): ConnEntry => ({ id: "a", name: "A", kind: "token", baseUrl: "https://proxy.example.test", token, tokenSetAt: "" });
const min = (n: number) => new Date(NOW.getTime() + n * 60_000);

describe("usage readings", () => {
  const used = (pct: number) => ({ used: pct * 10, limit: 1_000 });
  const saved = () => writeList({ version: 2, mode: "auto", setAt: "x", source: "ui", entries: [entry()] }, "none");
  const quotaMark = () => markFailure(entry(), { kind: "rate_limit", quota: true, resetsAt: min(60).toISOString() }, NOW);

  test("a mark ends early with a tenth left, stays in between, and is held past the claimed reset when empty", () => {
    saved();
    quotaMark();
    expect(quotaRead(entry(), used(93), min(1))).toBeNull();
    expect(healthNow(entry(), readState(), min(2)).until).toBe(min(60).toISOString());
    expect(quotaRead(entry(), used(100), min(55))).toBe("held");
    expect(healthNow(entry(), readState(), min(61))).toMatchObject({ status: "exhausted", until: min(70).toISOString() });
    // a silent address: the lease lapses and the entry is tried again
    expect(healthNow(entry(), readState(), min(71)).status).toBe("ok");
    quotaMark();
    expect(quotaRead(entry(), used(90), min(2))).toBe("back");
    expect(healthNow(entry(), readState(), min(3)).status).toBe("ok");
    expect(resultNow(entry(), readState())).toBeNull(); // no "last real call" was made up
  });

  test("the same token on another base URL is another quota: no readings, warning or quota mark carry over", () => {
    saved();
    quotaRead(entry(), used(85), min(0));
    setQuotaWarned(entry(), 80);
    quotaMark();
    const moved = { ...entry(), baseUrl: "https://other.example.test" };
    expect(quotaKept(moved)).toBeNull();
    expect(healthNow(moved, readState(), min(1)).status).toBe("ok");
    expect(healthNow({ ...entry(), baseUrl: "https://proxy.example.test/v1" }, readState(), min(1)).status).toBe("exhausted");
  });

  test("the central account's windows survive a re-read of the state file; unlimited forgets the token quota", () => {
    saved();
    const record = { fiveHour: { pct: 85, resetsAt: null, at: NOW.toISOString(), warned: 80 as const } };
    setCentral("https://proxy.example.test", record);
    quotaRead(entry(), used(85), min(0));
    quotaMark();
    expect(quotaRead(entry(), "unlimited", min(1))).toBe("back");
    expect(quotaKept(entry())).toBeNull();
    expect(centralKept("https://proxy.example.test")).toEqual(record);
  });

  test("readings are kept every 5 minutes for 3 hours and dropped when the count falls; a 429 keeps them and the warning", () => {
    saved();
    for (const [at, pct] of [[0, 10], [1, 11], [5, 12], [200, 20]] as const) quotaRead(entry(), used(pct), min(at));
    expect(quotaKept(entry())!.readings).toEqual([{ at: min(200).getTime(), used: 200 }]);
    quotaRead(entry(), used(30), min(205));
    setQuotaWarned(entry(), 80);
    noteQuota(entry(), { used: 990, inFlight: 0, limit: 1_000, resetsAt: null, at: min(206).toISOString() });
    expect(quotaKept(entry())).toMatchObject({ used: 990, warned: 80, readings: [{ used: 200 }, { used: 300 }] });
    quotaRead(entry(), used(5), min(210));
    expect(quotaKept(entry())!.readings).toEqual([{ at: min(210).getTime(), used: 50 }]);
    expect(quotaKept(entry("a-brand-new-token-value"))).toBeNull();
    expect(readFileSync(statePath(), "utf8")).not.toContain(SECRET);
  });
});

describe("connection health", () => {
  test("401/403 marks dead until the token is replaced; the fp reset needs no write", () => {
    expect(markFailure(entry(), { kind: "rejected" }, NOW)).toMatchObject({ status: "dead", reason: "rejected", fp: fingerprint(SECRET) });
    expect(healthNow(entry(), readState(), min(600))).toEqual({ status: "dead", until: null, reason: "rejected" });
    expect(healthNow(entry("a-brand-new-token-value"), readState(), NOW).status).toBe("ok");
    expect(markFailure(entry(), { kind: "rejected" }, min(1))).toBeNull(); // idempotent per (id, fp)
    expectMode(statePath(), 0o600);
    expect(readFileSync(statePath(), "utf8")).not.toContain(SECRET);
  });

  test("billing errors mark dead with reason billing", () => {
    expect(nextHealth(entry(), undefined, { kind: "billing" }, NOW)).toMatchObject({ status: "dead", reason: "billing" });
  });

  test("429 uses the reset time when given, else the 5/15/60 min backoff by strikes, at least retry_delay_ms", () => {
    const reset = min(42).toISOString();
    expect(nextHealth(entry(), undefined, { kind: "rate_limit", resetsAt: reset }, NOW)).toMatchObject({ status: "exhausted", until: reset, strikes: 1 });
    const h1 = markFailure(entry(), { kind: "rate_limit" }, NOW)!;
    expect(h1.until).toBe(new Date(NOW.getTime() + BACKOFF_MS[0]).toISOString());
    expect(markFailure(entry(), { kind: "rate_limit" }, min(1))).toBeNull(); // ten sessions failing at once: one strike
    const h2 = markFailure(entry(), { kind: "rate_limit" }, min(6))!;
    expect([h2.strikes, h2.until]).toEqual([2, new Date(min(6).getTime() + BACKOFF_MS[1]).toISOString()]);
    const h3 = nextHealth(entry(), { ...h2, until: min(7).toISOString() }, { kind: "rate_limit" }, min(30))!;
    const h4 = nextHealth(entry(), { ...h3, until: min(31).toISOString() }, { kind: "rate_limit", retryDelayMs: 2 * 3_600_000 }, min(40))!;
    expect(h3.until).toBe(new Date(min(30).getTime() + BACKOFF_MS[2]).toISOString());
    expect(h4.until).toBe(new Date(min(40).getTime() + 2 * 3_600_000).toISOString());
  });

  test("exhausted clears by itself after until; markOk clears the strikes", () => {
    markFailure(entry(), { kind: "rate_limit" }, NOW);
    expect(healthNow(entry(), readState(), min(4)).status).toBe("exhausted");
    expect(healthNow(entry(), readState(), min(6)).status).toBe("ok");
    markOk(entry());
    expect(readState().entries).toEqual({});
  });

  test("a real call that went through clears the exhausted mark at once, before its reset time; a failed one keeps it", () => {
    markFailure(entry(), { kind: "rate_limit", resetsAt: min(600).toISOString() }, NOW);
    recordResult(entry(), { ok: false, errorClass: "rate_limit" }, min(1));
    expect(healthNow(entry(), readState(), min(2)).status).toBe("exhausted");
    recordResult(entry(), { ok: true }, min(3));
    expect(healthNow(entry(), readState(), min(4)).status).toBe("ok");
    expect(readState().entries).toEqual({});
    expect(readState().results?.a?.lastOk).toBe(min(3).toISOString());
  });

  test("a call that went through clears the marks of entries with the same token and base URL, not another token's or route's", () => {
    const dup: ConnEntry = { ...entry(), id: "dup", name: "Default" };
    const other: ConnEntry = { ...entry("sk-test-other-token-wxyz"), id: "b", name: "B" };
    const proxy: ConnEntry = { ...entry(), id: "px", name: "Proxy", baseUrl: "https://other-proxy.example.test" }; // same token, another route
    writeList({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [entry(), dup, other, proxy] }, "none");
    for (const e of [entry(), dup, other, proxy]) markFailure(e, { kind: "rejected" }, NOW);
    recordResult(entry(), { ok: false, errorClass: "auth" }, min(1));
    expect(Object.keys(readState().entries).sort()).toEqual(["a", "b", "dup", "px"]); // a failed call keeps every mark
    recordResult(dup, { ok: true }, min(5));
    expect(Object.keys(readState().entries).sort()).toEqual(["b", "px"]);
    expect(healthNow(entry(), readState(), min(6)).status).toBe("ok");
    markFailure(entry(), { kind: "rejected" }, min(7));
    markOk(dup); // a good turn on the duplicate does the same
    expect(Object.keys(readState().entries).sort()).toEqual(["b", "px"]);
  });

  test("setCurrent keeps a sticky id beside the health records", () => {
    expect(getCurrent()).toBeNull();
    setCurrent("a");
    markFailure(entry(), { kind: "rejected" }, NOW);
    expect(getCurrent()).toBe("a");
    setCurrent(null);
    expect(readState()).toMatchObject({ version: 1, entries: { a: { status: "dead" } } });
    expect(readState().current).toBeUndefined();
  });
});
