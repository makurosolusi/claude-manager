import { describe, expect, test } from "bun:test";
import { TestThrottledError } from "../src/claude/connection.check.ts";
import type { ConnEntry, ConnTestResult } from "../src/claude/connections.types.ts";
import { ConnectionRecheck, RECHECK_BACKOFF_MS } from "../src/host/connection.recheck.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

// The cheap automatic recheck: a fake probe stands in for the one-turn `claude -p` ping.

const T0 = Date.parse("2026-12-14T10:00:00.000Z");
const MIN = 60_000;
const ok: ConnTestResult = { ok: true, message: "Connected.", fp: null, latencyMs: 5, errorClass: null };
const limited: ConnTestResult = { ok: false, message: "usage limit", fp: null, latencyMs: 5, errorClass: "rate_limit" };

function setup(answers: (ConnTestResult | Error)[], entries = [tokenEntry("a", "sk-one-AA")], ownerKept?: () => boolean) {
  let now = T0;
  const port = memPort(entries);
  const probed: string[] = [];
  const logs: string[] = [];
  const oks: string[] = [];
  const probe = async (e: ConnEntry) => {
    probed.push(e.id);
    const a = answers.shift() ?? ok;
    if (a instanceof Error) throw a;
    return a;
  };
  const recheck = new ConnectionRecheck({ port, probe, onOk: (e) => void oks.push(e.id), ownerKept, log: (l) => void logs.push(l), now: () => now });
  const exhaust = (id: string, untilMin: number) => port.mark(port.entries.find((e) => e.id === id)!, { kind: "rate_limit", resetsAt: new Date(now + untilMin * MIN).toISOString() }, new Date(now));
  return { port, probed, logs, oks, recheck, exhaust, released: () => oks.length, at: (min: number) => void (now = T0 + min * MIN) };
}

describe("the top entry while a lower one is current", () => {
  const two = () => [tokenEntry("a", "sk-one-AA"), tokenEntry("b", "sk-two-BB")];
  const minutes = async (w: ReturnType<typeof setup>, last: number) => {
    const at: number[] = [];
    await w.recheck.tick(); // seen
    for (let min = 1; min <= last; min++) {
      w.at(min);
      const before = w.probed.length;
      await w.recheck.tick();
      if (w.probed.length > before) at.push(min);
    }
    return at;
  };

  test("an unmarked top is probed on the backoff (one ping per wait) and an ok hands the entry to onOk", async () => {
    const down: ConnTestResult = { ok: false, message: "overloaded", fp: null, latencyMs: 5, errorClass: "server" }; // no mark: the top stays watched
    const w = setup([down, down, down, ok], two());
    w.port.current = "b";
    w.port.health_.clear();
    expect(await minutes(w, 20)).toEqual([1, 3, 8, 18]);
    expect(w.probed).toEqual(["a", "a", "a", "a"]);
    expect(w.oks).toEqual(["a"]);
    w.port.current = "a"; // onOk moved the chats back: the watch stops
    w.at(60);
    await w.recheck.tick();
    expect(w.probed).toHaveLength(4);
  });

  test("no probe when the top is current, marked, or the owner kept his pick of the lower one", async () => {
    const atTop = setup([], two());
    expect(await minutes(atTop, 15)).toEqual([]);
    const marked = setup([], two());
    marked.port.current = "b";
    marked.exhaust("a", 600);
    expect(await minutes(marked, 15)).toEqual([]);
    const kept = setup([], two(), () => true);
    kept.port.current = "b";
    expect(await minutes(kept, 15)).toEqual([]);
  });
});

describe("self-test on save", () => {
  test("an owner change calls each new or re-tokened entry once; tested ones are left alone", async () => {
    const w = setup([ok, ok], [tokenEntry("a", "sk-one-AA"), tokenEntry("b", "sk-two-BB"), tokenEntry("c", "sk-three-CC")]);
    w.port.fresh.add("c"); // a new entry
    w.port.replaceToken("a", "sk-new-ZZ");
    await w.recheck.ownerChanged();
    expect(w.probed).toEqual(["a", "c"]);
    expect(w.port.results).toEqual([{ id: "a", ok: true }, { id: "c", ok: true }]);
    await w.recheck.ownerChanged(); // recorded now: no second ping
    expect(w.probed).toEqual(["a", "c"]);
  });
});

describe("exhausted recheck", () => {
  test("reaching the reset time triggers one real call; ok clears the mark and resumes parked chats", async () => {
    const w = setup([ok]);
    w.exhaust("a", 30);
    await w.recheck.tick(); // seen exhausted, not due
    expect(w.probed).toEqual([]);
    w.at(31);
    await w.recheck.tick();
    expect(w.probed).toEqual(["a"]);
    expect(w.port.results).toEqual([{ id: "a", ok: true }]);
    expect(w.port.health_.has("a")).toBe(false);
    expect(w.released()).toBe(1);
    await w.recheck.tick(); // nothing more to check
    expect(w.probed).toEqual(["a"]);
  });

  test("still limited at the reset time: recorded and marked again with the next backoff", async () => {
    const w = setup([limited]);
    w.exhaust("a", 5);
    await w.recheck.tick();
    w.at(6);
    await w.recheck.tick();
    expect(w.port.results).toEqual([{ id: "a", ok: false }]);
    expect(w.port.marks.map((m) => m.failure)).toEqual([{ kind: "rate_limit", resetsAt: new Date(T0 + 5 * MIN).toISOString() }, { kind: "rate_limit" }]);
    expect(w.port.health(w.port.entries[0]!, new Date(T0 + 7 * MIN)).status).toBe("exhausted");
    expect(w.released()).toBe(0);
  });

  test("an owner change rechecks every exhausted token entry now, before its reset time", async () => {
    const w = setup([ok, ok], [tokenEntry("a", "sk-one-AA"), tokenEntry("b", "sk-two-BB"), tokenEntry("c", "sk-three-CC")]);
    w.exhaust("a", 300);
    w.exhaust("c", 300);
    await w.recheck.ownerChanged();
    expect(w.probed).toEqual(["a", "c"]);
    expect([...w.port.health_.keys()]).toEqual([]);
  });

  test("dispose aborts a running recheck: the probe's signal fires and nothing is written afterwards", async () => {
    let now = T0;
    const port = memPort([tokenEntry("a", "sk-one-AA"), tokenEntry("b", "sk-two-BB")]);
    let signal: AbortSignal | null = null;
    let finish: (r: ConnTestResult) => void = () => undefined;
    const probe = (_e: ConnEntry, s: AbortSignal) => ((signal = s), new Promise<ConnTestResult>((res) => (finish = res)));
    const recheck = new ConnectionRecheck({ port, probe, onOk: () => undefined, log: () => undefined, now: () => now });
    for (const id of ["a", "b"]) port.mark(port.entries.find((e) => e.id === id)!, { kind: "rate_limit", resetsAt: new Date(now + 60 * MIN).toISOString() }, new Date(now));
    const running = recheck.ownerChanged();
    await Bun.sleep(0);
    recheck.dispose();
    expect(signal!.aborted).toBe(true);
    finish(ok); // the killed run still answers
    await running;
    expect(port.results).toEqual([]); // not recorded, and "b" never probed
    expect(port.health_.size).toBe(2);
    now += 120 * MIN;
    await recheck.tick();
    expect(port.results).toEqual([]);
  });

  test("a probe refused by the Test cooldown is retried at the next tick; another error is logged, not thrown", async () => {
    const w = setup([new TestThrottledError(), ok]);
    w.exhaust("a", 300);
    await w.recheck.ownerChanged();
    expect(w.port.results).toEqual([]);
    await w.recheck.tick();
    expect(w.probed).toEqual(["a", "a"]);
    expect(w.port.results).toEqual([{ id: "a", ok: true }]);
    const x = setup([new Error("claude not found")]);
    x.exhaust("a", 300);
    await x.recheck.ownerChanged();
    expect(x.logs.join("\n")).toContain("connection a: recheck could not run: claude not found");
  });
});

describe("rejected recheck", () => {
  const rejected: ConnTestResult = { ok: false, message: "401", fp: null, latencyMs: 5, errorClass: "auth" };
  const offline: ConnTestResult = { ok: false, message: "proxy down", fp: null, latencyMs: 5, errorClass: "network" };
  const reject = (w: ReturnType<typeof setup>, id = "a") => w.port.mark(w.port.entries.find((e) => e.id === id)!, { kind: "rejected" }, new Date(T0));
  const status = (w: ReturnType<typeof setup>) => w.port.health(w.port.entries[0]!, new Date(T0)).status;

  test("a rejected entry is checked after 1, 2, 5, then every 10 min; an ok clears the mark and resumes parked chats", async () => {
    expect(RECHECK_BACKOFF_MS.map((ms) => ms / MIN)).toEqual([1, 2, 5, 10]);
    const w = setup([rejected, rejected, rejected, rejected, ok]);
    reject(w);
    await w.recheck.tick(); // seen
    const at: number[] = [];
    for (let min = 1; min <= 30; min++) {
      w.at(min);
      const before = w.probed.length;
      await w.recheck.tick();
      if (w.probed.length > before) at.push(min);
    }
    expect(at).toEqual([1, 3, 8, 18, 28]); // each wait counts from the last call; another 401 keeps the mark
    expect(w.port.results).toEqual([...Array(4).fill({ id: "a", ok: false }), { id: "a", ok: true }]);
    expect([status(w), w.released()]).toEqual(["ok", 1]);
  });

  test("a billing (dead) mark is rechecked too", async () => {
    const w = setup([ok]);
    w.port.mark(w.port.entries[0]!, { kind: "billing" }, new Date(T0));
    await w.recheck.tick();
    w.at(1);
    await w.recheck.tick();
    expect([w.probed, status(w)]).toEqual([["a"], "ok"]);
  });

  test("a network error on the recheck keeps the mark and records nothing; a thrown one too", async () => {
    const w = setup([offline, new Error("spawn failed")]);
    reject(w);
    await w.recheck.ownerChanged(); // the owner's change checks a rejected entry at once
    await w.recheck.ownerChanged();
    expect(w.probed).toEqual(["a", "a"]);
    expect(w.port.results).toEqual([]);
    expect([status(w), w.released()]).toEqual(["dead", 0]);
    expect(w.logs.join("\n")).toContain("connection a: recheck of the rejected mark inconclusive (network); mark kept");
  });

  test("an ok on one entry clears the rejected mark of a duplicate with the same token, not another token's", async () => {
    const w = setup([ok, rejected, rejected], [tokenEntry("a", "sk-one-AA"), tokenEntry("dup", "sk-one-AA"), tokenEntry("b", "sk-two-BB")]);
    for (const id of ["a", "dup", "b"]) reject(w, id);
    await w.recheck.ownerChanged();
    expect(w.probed).toEqual(["a", "dup", "b"]);
    expect([...w.port.health_.keys()]).toEqual(["b"]); // dup's later 401 is recorded, never a new mark by itself
  });
});
