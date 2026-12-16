import { describe, expect, test } from "bun:test";
import { fingerprint } from "../src/claude/connection.fingerprint.ts";
import { expiryWarnings, pickConnection, sameAccount } from "../src/claude/connections.pick.ts";
import type { ConnEntry, ConnHealth, ConnList, ConnStateFile } from "../src/claude/connections.types.ts";

const NOW = new Date("2026-12-12T10:00:00.000Z");
const tok = (id: string, more: Partial<ConnEntry> = {}): ConnEntry => ({ id, name: id.toUpperCase(), kind: "token", baseUrl: "https://p.example.test", token: `token-value-for-${id}`, tokenSetAt: "", ...more }); // test-only
const A = tok("a"), B = tok("b"), C = tok("c");
const list = (o: Partial<ConnList> = {}): ConnList => ({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [A, B, C], ...o });
const h = (e: ConnEntry, status: ConnHealth["status"], until?: string): ConnHealth => ({ fp: fingerprint(e.token!), status, strikes: 1, at: "", ...(until ? { until } : {}) });
const state = (entries: Record<string, ConnHealth> = {}, current?: string): ConnStateFile => ({ version: 1, ...(current ? { current } : {}), entries });
const later = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

describe("pick", () => {
  test("auto: the first healthy from the top, skipping dead and exhausted", () => {
    expect(pickConnection(list(), state(), NOW)).toEqual({ entry: A, failedOver: false, waitUntil: null, allUnusable: false });
    expect(pickConnection(list(), state({ a: h(A, "dead"), b: h(B, "exhausted", later(5)) }), NOW)).toMatchObject({ entry: C, failedOver: true });
    expect(pickConnection(list(), state({ a: h(A, "exhausted", later(-1)) }), NOW).entry).toBe(A); // reset time passed
  });

  test("tryExhausted (the owner's message): with none usable an exhausted entry is tried, current first; a dead one never", () => {
    const one = list({ entries: [A] });
    const marked = state({ a: h(A, "exhausted", later(600)) });
    expect(pickConnection(one, marked, NOW)).toMatchObject({ entry: null, allUnusable: true });
    expect(pickConnection(one, marked, NOW, { tryExhausted: true }).entry).toBe(A);
    expect(pickConnection(list(), state({ a: h(A, "dead"), b: h(B, "exhausted", later(5)), c: h(C, "exhausted", later(5)) }, "c"), NOW, { tryExhausted: true }).entry).toBe(C);
    expect(pickConnection(one, state({ a: h(A, "dead") }), NOW, { tryExhausted: true }).entry).toBeNull();
    expect(pickConnection(list(), state({ c: h(C, "exhausted", later(5)) }), NOW, { tryExhausted: true }).entry).toBe(A); // usable still wins
  });

  test("manual: preferred first, still failing over when it dies", () => {
    const m = list({ mode: "manual", preferred: "b" });
    expect(pickConnection(m, state(), NOW)).toMatchObject({ entry: B, failedOver: false });
    expect(pickConnection(m, state({ b: h(B, "dead") }), NOW)).toMatchObject({ entry: A, failedOver: true });
  });

  test("sticky current wins while usable; fromTop and a failed current go back to the top", () => {
    expect(pickConnection(list(), state({}, "c"), NOW).entry).toBe(C);
    expect(pickConnection(list(), state({}, "c"), NOW, { fromTop: true }).entry).toBe(A);
    expect(pickConnection(list(), state({ c: h(C, "dead") }, "c"), NOW).entry).toBe(A);
    expect(pickConnection(list(), state({}, "gone"), NOW).entry).toBe(A); // never anything not in the list
  });

  test("replacing a token resets its health", () => {
    const fresh = tok("a", { token: "a-brand-new-token-value" });
    expect(pickConnection(list({ entries: [fresh, B] }), state({ a: h(A, "dead") }), NOW).entry).toBe(fresh);
  });

  test("none usable: waits for the earliest reset; all dead: no wait; empty: nothing", () => {
    const all = state({ a: h(A, "exhausted", later(30)), b: h(B, "exhausted", later(10)), c: h(C, "dead") });
    expect(pickConnection(list(), all, NOW)).toEqual({ entry: null, failedOver: true, waitUntil: later(10), allUnusable: true });
    expect(pickConnection(list(), state({ a: h(A, "dead"), b: h(B, "dead"), c: h(C, "dead") }), NOW).waitUntil).toBeNull();
    expect(pickConnection(list({ entries: [] }), state(), NOW)).toEqual({ entry: null, failedOver: false, waitUntil: null, allUnusable: false });
  });
});

describe("one account behind two entries", () => {
  const D = tok("d", { token: A.token }); // test-only: the same token as A under another name
  test("sameAccount groups entries with the same fingerprint; a lone token is in no group", () => {
    const login1: ConnEntry = { id: "l1", name: "L1", kind: "login", tokenSetAt: "" };
    const login2: ConnEntry = { ...login1, id: "l2", name: "L2" };
    expect(sameAccount([A, B, D, C])).toEqual([[A, D]]);
    expect(sameAccount([A, login1, D, login2]).map((g) => g.map((e) => e.id))).toEqual([["a", "d"], ["l1", "l2"]]);
    expect(sameAccount([A, B])).toEqual([]);
  });

  test("skipSame never picks a duplicate of the failed token on the same base URL as its backup", () => {
    const l = list({ entries: [A, D, B] });
    expect(pickConnection(l, state({ a: h(A, "dead") }), NOW, { fromTop: true, skipSame: A }).entry).toBe(B);
    expect(pickConnection(list({ entries: [A, D] }), state({ a: h(A, "dead") }), NOW, { skipSame: A }).entry).toBeNull();
  });

  test("skipSame keeps the same token behind another base URL: another route, as the mark clear rule says", () => {
    const P = tok("p", { token: A.token, baseUrl: "https://other.example.test" }); // test-only
    expect(pickConnection(list({ entries: [A, P] }), state({ a: h(A, "dead") }), NOW, { fromTop: true, skipSame: A }).entry).toBe(P);
  });

  test("avoid never picks the listed ids, usable or not", () => {
    expect(pickConnection(list({ entries: [A, B, C] }), state(), NOW, { avoid: ["a"] }).entry).toBe(B);
    expect(pickConnection(list({ entries: [A] }), state(), NOW, { avoid: ["a"] }).entry).toBeNull();
  });
});

describe("expiry warnings", () => {
  test("from 3 days before, and past dates; never changes health", () => {
    const l = list({ entries: [tok("a", { expiresOn: "2026-12-15" }), tok("b", { expiresOn: "2026-12-16" }), tok("c", { expiresOn: "2026-12-10" })] });
    expect(expiryWarnings(l, NOW)).toEqual([{ id: "a", name: "A", expiresOn: "2026-12-15", daysLeft: 3 }, { id: "c", name: "C", expiresOn: "2026-12-10", daysLeft: -2 }]);
    expect(pickConnection(l, state(), NOW).entry?.id).toBe("a");
  });
});
