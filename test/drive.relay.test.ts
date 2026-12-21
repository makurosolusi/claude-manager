import { describe, expect, test } from "bun:test";
import { DRIVE_PLAN_CONFIRM_MS, DRIVE_TAB_TIMEOUT_MS, driveTabWaitMs, type DriveEvent, type DriveResult } from "../src/host/drive.types.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { createDriveRelay, pickTab } from "../src/server/drive.relay.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { MANAGER_DRIVE_EVENT, MANAGER_DRIVE_KEY, readManagerDrive, writeManagerDrive } from "../src/web/lib/drive.pref.ts";
import { ENTRIES } from "../src/web/lib/settings.registry.ts";

// test-only values
const EVENT = (id = "op-1"): DriveEvent => ({ type: "drive", id, by: "Otter", at: 1, args: { op: "look" } });
const OK: DriveResult = { ok: true, done: "looked" };

function tab(o: { hello?: boolean; activeAt?: number; visible?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const ws = { data: { deviceId: null, hello: o.hello ?? true, subs: new Set(), helloTimer: null, activeAt: o.activeAt, visible: o.visible }, readyState: 1, send: (s: string) => sent.push(JSON.parse(s)), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as Ws, sent };
}

function relay(tabs: Ws[], timeoutMs = 1000) {
  const done: [string, DriveResult][] = [];
  const sent: [Ws, DriveEvent][] = [];
  const r = createDriveRelay({ send: (ws, e) => sent.push([ws, e]), tabs: () => tabs, done: async (id, result) => done.push([id, result]), timeoutMs, now: () => 0 });
  return { r, done, sent };
}

describe("pickTab", () => {
  test("the visible tab with the latest activity wins; hidden and not-hello'd ones never do", () => {
    const [old, late, hidden, early] = [tab({ activeAt: 10, visible: true }), tab({ activeAt: 30, visible: true }), tab({ activeAt: 50, visible: false }), tab({ hello: false, activeAt: 90, visible: true })];
    expect(pickTab([old.ws, late.ws, hidden.ws, early.ws])).toBe(late.ws);
  });
  test("no tab that reported → none; only hidden ones → hidden", () => {
    expect(pickTab([])).toBe("none");
    expect(pickTab([tab().ws])).toBe("none"); // hello'd but never sent dactive: no drive executor there
    expect(pickTab([tab({ activeAt: 1, visible: false }).ws, tab({ activeAt: 2, visible: false }).ws])).toBe("hidden");
  });
});

describe("drive relay", () => {
  test("no tab or only hidden tabs → the host gets no-tab / hidden at once, nothing is sent", () => {
    const none = relay([]);
    none.r.deliver(EVENT());
    expect(none.done.map(([id, r]) => [id, r.ok, r.error])).toEqual([["op-1", false, "no-tab"]]);
    const hidden = relay([tab({ activeAt: 1, visible: false }).ws]);
    hidden.r.deliver(EVENT());
    expect([hidden.done[0]![1].error, hidden.sent.length]).toEqual(["hidden", 0]);
  });

  test("onActive keeps visibility and time; the op goes to one tab and its dresult reaches the host", () => {
    const [a, b] = [tab(), tab()];
    let t = 0;
    const done: [string, DriveResult][] = [];
    const sent: Ws[] = [];
    const r = createDriveRelay({ send: (ws) => sent.push(ws), tabs: () => [a.ws, b.ws], done: async (id, result) => done.push([id, result]), now: () => ++t });
    r.onActive(a.ws, true);
    r.onActive(b.ws, true);
    r.onActive(b.ws, false); // b went to the background
    expect([b.ws.data.visible, b.ws.data.activeAt]).toEqual([false, 3]);
    r.deliver(EVENT());
    expect(sent).toEqual([a.ws]);
    expect(r.onResult(a.ws, "op-1", OK)).toBe(true);
    expect(done).toEqual([["op-1", OK]]);
    expect(r.onResult(a.ws, "op-1", OK)).toBe(false); // answered once
    r.stop();
  });

  test("a dresult from another socket, an unknown id or a malformed result is ignored", () => {
    const [a, b] = [tab({ activeAt: 1, visible: true }), tab({ activeAt: 0, visible: true })];
    const { r, done } = relay([a.ws, b.ws]);
    r.deliver(EVENT());
    expect(r.onResult(b.ws, "op-1", OK)).toBe(false);
    expect(r.onResult(a.ws, "op-2", OK)).toBe(false);
    expect(r.onResult(a.ws, "op-1", { done: "x" })).toBe(false);
    expect(done).toEqual([]);
    expect(r.onResult(a.ws, "op-1", OK)).toBe(true);
    r.stop();
  });

  test("no answer within the tab timeout → timeout to the host, and a late dresult is dropped", async () => {
    const a = tab({ activeAt: 1, visible: true });
    const { r, done } = relay([a.ws], 20);
    r.deliver(EVENT());
    await Bun.sleep(40);
    expect(done.map(([, x]) => x.error)).toEqual(["timeout"]);
    expect(r.onResult(a.ws, "op-1", OK)).toBe(false);
  });

  test("the target socket closing ends its op at once", () => {
    const a = tab({ activeAt: 1, visible: true });
    const { r, done } = relay([a.ws]);
    r.deliver(EVENT());
    r.leave(a.ws);
    expect(done.map(([, x]) => x.error)).toEqual(["no-tab"]);
  });
});

describe("drive through the hub feeds", () => {
  const feedsWith = (to: Ws[]) => {
    let push: (e: HostEvent) => void = () => {};
    const done: string[] = [];
    const feeds = createFeeds({ subscribe: ((_: string, on: (e: HostEvent) => void) => ((push = on), () => {})) as never, voiceTo: () => to, drive: { done: async (id) => done.push(id) } });
    return { feeds, push: (e: HostEvent) => push(e), done };
  };

  test("a drive event reaches one owner tab once, even when several feeds carry it", () => {
    const [a, b] = [tab({ activeAt: 2, visible: true }), tab({ activeAt: 1, visible: true })];
    const { feeds, push } = feedsWith([a.ws, b.ws]);
    feeds.watchVoice(a.ws);
    push(EVENT() as HostEvent);
    push(EVENT() as HostEvent);
    expect([a.sent.map((f) => f.type), b.sent.length]).toEqual([["drive"], 0]);
    expect(a.sent[0]).toMatchObject({ id: "op-1", by: "Otter", args: { op: "look" } });
    feeds.stop();
  });

  test("a read-only dashboard (voiceTo empty) is never driven: the host hears no-tab", () => {
    const a = tab({ activeAt: 1, visible: true });
    const { feeds, push, done } = feedsWith([]);
    feeds.watchVoice(a.ws);
    push(EVENT() as HostEvent);
    expect([a.sent.length, done]).toEqual([0, ["op-1"]]);
    feeds.stop();
  });
});

describe("drive preference", () => {
  const mem = (v: string | null) => ({ v, getItem: function () { return this.v; }, setItem: function (_k: string, x: string) { this.v = x; } });
  test("on by default and unless exactly off; write stores on/off and fires the change event", () => {
    expect(readManagerDrive(mem(null))).toBe(true);
    expect(readManagerDrive(mem("on"))).toBe(true);
    expect(readManagerDrive(mem("off"))).toBe(false);
    expect(readManagerDrive({ getItem: () => { throw new Error("blocked"); } })).toBe(true);
    const store = mem(null);
    const target = new EventTarget();
    const seen: unknown[] = [];
    target.addEventListener(MANAGER_DRIVE_EVENT, (e) => seen.push((e as CustomEvent).detail));
    writeManagerDrive(false, store, target);
    expect([store.v, readManagerDrive(store)]).toEqual(["off", false]);
    writeManagerDrive(true, store, target);
    expect([store.v, seen]).toEqual(["on", [false, true]]);
    expect(MANAGER_DRIVE_KEY).toBe("cm-manager-drive");
  });
  test("the setting lives in General, in this browser, with no gate", () => {
    expect(ENTRIES.find((e) => e.id === "manager-drive")).toMatchObject({ section: "general", store: "browser", scope: "browser", gate: "none" });
  });
});

describe("drive relay waits per op (T-857)", () => {
  test("without a fixed timeout, a plan waits for the owner's Run plus each step; a plain op waits one tab timeout", () => {
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => (waits.push(ms ?? 0), real(fn, 0x7fffffff))) as typeof setTimeout;
    try {
      const t = tab({ activeAt: 1, visible: true });
      const r = createDriveRelay({ send: () => {}, tabs: () => [t.ws], done: async () => {} });
      const plan: DriveEvent = { ...EVENT("p"), args: { op: "plan", steps: [{ op: "look" }, { op: "click", target: "button:Go" }] } };
      r.deliver(EVENT("a"));
      r.deliver(plan);
      expect(waits).toEqual([DRIVE_TAB_TIMEOUT_MS, driveTabWaitMs(plan.args)]);
      expect(waits[1]).toBe(2 * DRIVE_TAB_TIMEOUT_MS + DRIVE_PLAN_CONFIRM_MS);
      r.stop();
    } finally {
      globalThis.setTimeout = real;
    }
  });
});
