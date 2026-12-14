import { describe, expect, test } from "bun:test";
import { TestThrottledError } from "../src/claude/connection.check.ts";
import type { ConnEntry, ConnTestResult } from "../src/claude/connections.types.ts";
import { ConnectionRecheck } from "../src/host/connection.recheck.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

// The cheap automatic recheck: a fake probe stands in for the one-turn `claude -p` ping.

const T0 = Date.parse("2026-12-14T10:00:00.000Z");
const MIN = 60_000;
const ok: ConnTestResult = { ok: true, message: "Connected.", fp: null, latencyMs: 5, errorClass: null };
const limited: ConnTestResult = { ok: false, message: "usage limit", fp: null, latencyMs: 5, errorClass: "rate_limit" };

function setup(answers: (ConnTestResult | Error)[], entries = [tokenEntry("a", "sk-one-AA")]) {
  let now = T0;
  const port = memPort(entries);
  const probed: string[] = [];
  const logs: string[] = [];
  let released = 0;
  const probe = async (e: ConnEntry) => {
    probed.push(e.id);
    const a = answers.shift() ?? ok;
    if (a instanceof Error) throw a;
    return a;
  };
  const recheck = new ConnectionRecheck({ port, probe, onOk: () => void released++, log: (l) => void logs.push(l), now: () => now });
  const exhaust = (id: string, untilMin: number) => port.mark(port.entries.find((e) => e.id === id)!, { kind: "rate_limit", resetsAt: new Date(now + untilMin * MIN).toISOString() }, new Date(now));
  return { port, probed, logs, recheck, exhaust, released: () => released, at: (min: number) => void (now = T0 + min * MIN) };
}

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
