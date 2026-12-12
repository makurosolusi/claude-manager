import { describe, expect, test } from "bun:test";
import type { Finding } from "../src/supervise/watchdog.detect.ts";
import { WatchLadder, type WatchTarget } from "../src/supervise/watchdog.ladder.ts";
import { ACT_WINDOW_MS, DRAIN_GRACE_MS } from "../src/supervise/watchdog.rules.ts";
import { MID, MIN, recorder, T0 } from "./watchdog.fixture.ts";

const target = (o: Partial<WatchTarget> = {}): WatchTarget => ({
  managerId: MID, agentId: "ag1", taskId: "task-1", role: "coder", rid: "r-ag1", unsafe: false, tokens: 5,
  line: (f) => `[watch r-ag1 coder · ${f.detail}]`, title: (f) => `${f.kind}: coder r-ag1`, ...o,
});
const poll = (clear: boolean): Finding => ({ kind: "polling", clear, detail: "polling", suggest: "s" });
const hang = (clear: boolean): Finding => ({ kind: "hang", clear, detail: "hang", suggest: "s" });

describe("ladder", () => {
  test("one alert per episode; a note only when the manager is idle; it reopens after it cleared", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [poll(false)], T0);
    await l.step(target(), [poll(false)], T0 + MIN);
    expect(r.alerts).toHaveLength(1);
    expect(r.notes).toHaveLength(0);
    expect(l.alertOf(MID, "ag1")).toEqual({ alert: "[watch r-ag1 coder · polling]", escalated: false });
    await l.step(target(), [], T0 + 2 * MIN);
    expect(l.alertOf(MID, "ag1")).toBeUndefined();
    expect(r.episodes.at(-1)).toMatchObject({ kind: "polling", acted: "cleared", endedAt: new Date(T0 + 2 * MIN).toISOString() });
    r.idle = true;
    await l.step(target(), [poll(false)], T0 + 3 * MIN);
    expect(r.alerts).toHaveLength(2);
    expect(r.notes).toEqual(["[watch r-ag1 coder · polling]"]);
  });

  test("a clear case drains first, then stops the worker hard if it still runs 2 min later; close undrains", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [poll(true)], T0);
    expect(r.drains).toEqual(["ag1:polling"]);
    expect(r.stops).toEqual([]);
    await l.step(target(), [], T0 + MIN); // tools denied: polling stops, the drain holds
    await l.step(target(), [], T0 + DRAIN_GRACE_MS);
    expect(r.stops).toEqual(["task-1"]);
    expect(r.episodes.map((e) => `${e.step}${e.action ? `:${e.action}` : ""}`)).toEqual(["alert", "auto-stop:drain", "auto-stop:stop"]);
    l.close(MID, "ag1", T0 + 3 * MIN);
    expect(r.undrains).toEqual(["ag1"]);
    expect(r.episodes.at(-1)).toMatchObject({ acted: "host", role: "coder" });
    expect(r.owner).toEqual([]); // the host resolved it: no owner notice
  });

  test("a clear hang is stopped at once (a drain needs a tool call); an alert-only hang is not", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [hang(false)], T0);
    expect(r.stops).toEqual([]);
    await l.step(target(), [hang(true)], T0 + MIN);
    expect(r.stops).toEqual(["task-1"]);
    expect(r.drains).toEqual([]);
  });

  test("never acts on an unsafe worker, nor with auto-act off", async () => {
    for (const o of [{ unsafe: true }, {}]) {
      const { r, deps } = recorder();
      const l = new WatchLadder({ ...deps, autoAct: !("unsafe" in o) ? false : true });
      await l.step(target(o), [poll(true), hang(true)], T0);
      await l.step(target(o), [poll(true), hang(true)], T0 + DRAIN_GRACE_MS);
      expect(r.drains).toEqual([]);
      expect(r.stops).toEqual([]);
      expect(r.alerts).toHaveLength(2);
    }
  });

  test("the owner is notified once when the manager has not acted within the act window", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [poll(false)], T0);
    await l.step(target(), [poll(false)], T0 + ACT_WINDOW_MS - 1);
    expect(r.owner).toEqual([]);
    await l.step(target(), [poll(false)], T0 + ACT_WINDOW_MS);
    await l.step(target(), [poll(false)], T0 + ACT_WINDOW_MS + MIN);
    expect(r.owner).toEqual(["polling: coder r-ag1 · manager did not act"]);
    expect(l.alertOf(MID, "ag1")?.escalated).toBe(true);
    expect(r.episodes.at(-1)).toMatchObject({ step: "owner", acted: "none" });
  });

  test("a manager that cites the alert (acted) keeps the owner out", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    await l.step(target(), [poll(false)], T0);
    r.acted = true;
    await l.step(target(), [poll(false)], T0 + ACT_WINDOW_MS + MIN);
    expect(r.owner).toEqual([]);
    await l.step(target(), [], T0 + ACT_WINDOW_MS + 2 * MIN);
    expect(r.episodes.at(-1)).toMatchObject({ acted: "manager" });
  });

  test("a manager session's episode goes straight to the owner, once, with no alert or action", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    const mgr = target({ agentId: "manager", manager: true, title: (f) => `${f.kind}: manager aaaaaaaa` });
    await l.step(mgr, [hang(true)], T0);
    await l.step(mgr, [hang(true)], T0 + ACT_WINDOW_MS * 2);
    expect(r.owner).toEqual(["hang: manager aaaaaaaa"]);
    expect(r.alerts).toEqual([]);
    expect(r.stops).toEqual([]);
  });

  test("a manager's own polling or pseudo-work alerts it first; the owner only if still open after the act window", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    const mgr = target({ agentId: "manager", manager: true, unsafe: true, title: (f) => `${f.kind}: manager aaaaaaaa` });
    await l.step(mgr, [poll(true)], T0);
    expect(r.owner).toEqual([]);
    expect(r.alerts.map((a) => a.agentId)).toEqual(["manager"]);
    expect(r.drains).toEqual([]);
    await l.step(mgr, [poll(true)], T0 + ACT_WINDOW_MS);
    await l.step(mgr, [poll(true)], T0 + ACT_WINDOW_MS + MIN);
    expect(r.owner).toEqual(["polling: manager aaaaaaaa"]);
    const { r: r2, deps: d2 } = recorder();
    const l2 = new WatchLadder(d2);
    await l2.step(mgr, [poll(false)], T0);
    await l2.step(mgr, [], T0 + MIN); // it stopped: nothing reaches the owner
    await l2.step(mgr, [], T0 + ACT_WINDOW_MS + MIN);
    expect(r2.owner).toEqual([]);
  });

  test("a failing alert is logged with context and retried on the next tick", async () => {
    const { r, deps } = recorder();
    const l = new WatchLadder(deps);
    r.failAlert = true;
    await l.step(target(), [poll(false)], T0);
    expect(r.logs[0]).toContain("disk full");
    expect(r.logs[0]).toContain(MID);
    r.failAlert = false;
    await l.step(target(), [poll(false)], T0 + MIN);
    await l.step(target(), [poll(false)], T0 + 2 * MIN);
    expect(r.alerts).toHaveLength(1);
  });
});
