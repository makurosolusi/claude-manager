import { describe, expect, test } from "bun:test";
import { alertStillSuspended, hostSuspendWatch } from "../src/host/crash.cut.ts";
import type { ExitReason, ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { newRecord } from "../src/host/manager.spawn.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { SUSPENDED_ALERT_MIN, SuspendWatch } from "../src/host/suspend.watch.ts";

// The watchdog's check of managers without a child: suspended with open tasks, not by the owner, past the grace time:
// one alert per episode, never repeated.

const T0 = Date.parse("2026-12-14T09:00:00.000Z"); // test-only clock
const MIN = 60_000;

function setup() {
  const recs: ManagerRecord[] = [];
  const open = new Map<string, number>();
  const alerts: [string, number][] = [];
  let now = T0;
  const watch = new SuspendWatch({ list: () => recs, openTasks: (id) => open.get(id) ?? 0, alert: (r, n) => void alerts.push([r.id, n]), now: () => now });
  const add = (id: string, reason: ExitReason, at = T0) => {
    const r: ManagerRecord = { ...newRecord({ id, cwd: "/w", agent: "manager" }, new Date(T0)), status: "suspended", exit: { code: null, signal: null, at: new Date(at).toISOString(), reason } };
    recs.push(r);
    return r;
  };
  return { recs, open, alerts, watch, add, at: (ms: number) => void (now = T0 + ms) };
}

describe("suspended with open tasks", () => {
  test("alerts once per episode after the grace time; a new episode alerts again", () => {
    const s = setup();
    const m = s.add("m1", "cut");
    s.open.set("m1", 2);
    s.at((SUSPENDED_ALERT_MIN - 1) * MIN);
    expect(s.watch.tick()).toEqual([]);
    s.at(SUSPENDED_ALERT_MIN * MIN);
    expect(s.watch.tick()).toEqual(["m1"]);
    s.at(3 * SUSPENDED_ALERT_MIN * MIN);
    expect(s.watch.tick()).toEqual([]); // the same episode: never again
    expect(s.alerts).toEqual([["m1", 2]]);
    m.exit = { ...m.exit!, at: new Date(T0 + 2 * SUSPENDED_ALERT_MIN * MIN).toISOString() }; // resumed, suspended again
    expect(s.watch.tick()).toEqual(["m1"]);
  });

  test("no open tasks, the owner's stop, the idle reaper, or a running manager: no alert", () => {
    const s = setup();
    s.add("none", "cut");
    for (const [id, why] of [["own", "owner"], ["idle", "reaped"]] as const) (s.add(id, why), s.open.set(id, 1));
    const running = s.add("run", "cut");
    running.status = "working";
    s.open.set("run", 1);
    s.at(60 * MIN);
    expect(s.watch.tick()).toEqual([]);
    expect(s.alerts).toEqual([]);
  });

  test("the host watch marks the record, so its status event carries the alert to Telegram, and notifies the owner", () => {
    const s = setup();
    const m = s.add("m1", "cut");
    const patched: ManagerRecord["exit"][] = [];
    const notified: string[] = [];
    const reg = { list: () => [m], recordExit: (_id: string, p: { exit: ManagerRecord["exit"] }) => (patched.push(p.exit), m) } as unknown as Pick<ManagerRegistry, "list" | "recordExit">;
    const watch = hostSuspendWatch({ reg, db: null, notify: (id) => void notified.push(id), log: () => undefined });
    expect(watch.tick()).toEqual([]); // no tasks.db: no open tasks known, no alert
    const tg: OutItem[] = [];
    alertStillSuspended(m, 3, { notify: (id) => void notified.push(id), mark: (r, n) => reg.recordExit(r.id, { exit: { ...r.exit!, stillOpen: n } }), log: () => undefined, report: () => false });
    expect(notified).toEqual(["m1"]);
    expect(patched).toEqual([{ ...m.exit!, stillOpen: 3 }]);
    const n = createNotifier({
      settings: () => ({ ...TELEGRAM_DEFAULTS }), afk: () => false, watching: () => false, inQuiet: () => false, now: () => T0, nameOf: () => "noc",
      push: (i) => (tg.push(i), true), issue: () => "n1",
    });
    n.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: { ...m, exit: patched[0]! } });
    expect(tg).toEqual([{ kind: "failed", managerId: "m1", text: "Still suspended: noc has 3 open task(s) (cut).", urgent: false, dedupe: `still:m1:${m.exit!.at}` }]);
  });

  test("an episode marked alerted on the record (exit.stillOpen) is not alerted again after a host restart", () => {
    const s = setup(); // a fresh watch, as after a restart
    const m = s.add("m1", "cut");
    m.exit = { ...m.exit!, stillOpen: 2 };
    s.open.set("m1", 2);
    s.at(60 * MIN);
    expect(s.watch.tick()).toEqual([]);
  });

  test("a budget stop or a host restart that stays suspended counts", () => {
    const s = setup();
    for (const [id, why] of [["b", "budget"], ["h", "host-restart"]] as const) (s.add(id, why), s.open.set(id, 1));
    s.at(SUSPENDED_ALERT_MIN * MIN);
    expect(s.watch.tick()).toEqual(["b", "h"]);
  });
});
