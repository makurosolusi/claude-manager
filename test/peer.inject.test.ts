import { expect, test } from "bun:test";
import { defaultPeerTarget, goesOnAs, peerInjector, type PeerRegistry } from "../src/host/peer.inject.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";

const rec = (id: string, o: Partial<ManagerRecord> = {}): ManagerRecord =>
  ({ id, cwd: `/p/${id}`, mode: "chat", status: "waiting", createdAt: "2026-12-01T00:00:00Z", lastEventAt: null, ...o }) as ManagerRecord;

function fakeReg(list: ManagerRecord[], idle: Record<string, boolean>) {
  const sent: [string, string][] = [];
  const notes: [string, string][] = [];
  const reg: PeerRegistry = {
    list: () => list,
    managerIdle: (id) => idle[id] ?? false,
    send: async (id, text) => void sent.push([id, text]),
    workerControl: (id) => ({ note: async (text) => void notes.push([id, text]) }),
  };
  return { reg, sent, notes };
}

test("a busy manager gets a note and no turn", async () => {
  const f = fakeReg([rec("m1", { status: "working" })], { m1: false });
  expect(await peerInjector(f.reg, () => false)("m1", "hi")).toBe("note");
  expect(f.sent).toEqual([]);
  expect(f.notes).toEqual([["m1", "hi"]]);
});

test("an idle manager and a suspended one get a turn", async () => {
  const f = fakeReg([rec("m1"), rec("m2", { status: "suspended" })], { m1: true, m2: false });
  const inject = peerInjector(f.reg, () => false);
  expect(await inject("m1", "a")).toBe("turn");
  expect(await inject("m2", "b")).toBe("turn");
  expect(f.sent).toEqual([["m1", "a"], ["m2", "b"]]);
  expect(f.notes).toEqual([]);
});

test("a budget-paused manager is held: no turn and no note, whether idle, suspended or busy", async () => {
  const f = fakeReg([rec("m1"), rec("m2", { status: "suspended" }), rec("m3", { status: "working" })], { m1: true });
  const inject = peerInjector(f.reg, () => true);
  expect(await inject("m1", "a")).toBe("held");
  expect(await inject("m2", "b")).toBe("held");
  expect(await inject("m3", "c")).toBe("held");
  expect(f.sent).toEqual([]);
  expect(f.notes).toEqual([]);
});

test("an unknown manager is missing and nothing is sent", async () => {
  const f = fakeReg([rec("m1")], { m1: true });
  expect(await peerInjector(f.reg, () => false)("nope", "a")).toBe("missing");
  expect(f.sent).toEqual([]);
  expect(f.notes).toEqual([]);
});

test("the default target is the most recently active attended chat manager", () => {
  const list = [
    rec("old", { lastEventAt: "2026-12-10T00:00:00Z" }),
    rec("new", { lastEventAt: "2026-12-15T00:00:00Z" }),
    rec("job", { lastEventAt: "2026-12-16T00:00:00Z", unattended: true }),
    rec("term", { lastEventAt: "2026-12-16T00:00:00Z", mode: "terminal" }),
  ];
  expect(defaultPeerTarget(list)).toBe("new");
  expect(defaultPeerTarget([])).toBeNull();
});

test("Central, when one exists, is the default target before the most recently active manager", () => {
  const list = [rec("new", { lastEventAt: "2026-12-15T00:00:00Z" }), rec("central", { lastEventAt: "2026-12-01T00:00:00Z", central: true })];
  expect(defaultPeerTarget(list)).toBe("central");
});

test("a wake follows a handed-over chat to the last one that still exists, and a loop ends", () => {
  const chain = [rec("a", { continuedIn: "b" }), rec("b", { continuedIn: "c" }), rec("c", { continuedIn: "gone" }), rec("x", { continuedIn: "y" }), rec("y", { continuedIn: "x" })];
  expect(["a", "c", "x", "unknown"].map((id) => goesOnAs(chain, id))).toEqual(["c", "c", "y", "unknown"]);
});
