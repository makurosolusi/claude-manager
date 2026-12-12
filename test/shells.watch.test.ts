import { describe, expect, test } from "bun:test";
import type { ShellInfo } from "../src/host/shells.types.ts";
import { ShellWatch } from "../src/supervise/shells.watch.ts";

const MIN = 60_000;
const shell = (state: ShellInfo["state"], o: Partial<ShellInfo> = {}): ShellInfo => ({
  taskId: "sh1", cmd: "bun src/cli.ts eval run --quick", cwd: "/w", startedBy: "manager", managerId: "m1", startedAt: 0, expectedMs: 10 * MIN, expectSource: "class", state, ...o,
});
const watch = (idle = false) => {
  const alerts: { agentId: string; text: string }[] = [];
  const notes: string[] = [];
  const owner: string[] = [];
  const logs: string[] = [];
  const w = new ShellWatch({
    alert: (_m, agentId, text) => (alerts.push({ agentId, text }), `al-${alerts.length}`), idle: () => idle,
    note: async (_m, text) => void notes.push(text), notifyOwner: async (_m, title) => void owner.push(title), log: (l) => logs.push(l),
  });
  return { w, alerts, notes, owner, logs };
};

describe("shell watch", () => {
  test("one alert at late, one at very late with the owner notified, nothing in between", async () => {
    const { w, alerts, owner } = watch();
    await w.step("m1", [shell("ok")], 5 * MIN);
    expect(alerts).toEqual([]);
    for (const t of [10, 11, 12]) await w.step("m1", [shell("late")], t * MIN);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ agentId: "shell:sh1" });
    expect(alerts[0]!.text).toContain("late");
    expect(alerts[0]!.text).toContain("suggest:");
    expect(owner).toEqual([]);
    for (const t of [20, 21]) await w.step("m1", [shell("very-late", { progress: { done: 7, total: 40 } })], t * MIN);
    expect(alerts).toHaveLength(2);
    expect(alerts[1]!.text).toContain("very-late");
    expect(alerts[1]!.text).toContain("7/40");
    expect(owner).toHaveLength(1);
    expect(owner[0]).toContain("very-late");
    expect(owner[0]).not.toContain("eval run"); // the owner's title never carries the command
  });

  test("a shell first seen very late gets its one alert, and an idle manager is also sent a note", async () => {
    const { w, alerts, notes, owner } = watch(true);
    await w.step("m1", [shell("very-late")], 25 * MIN);
    await w.step("m1", [shell("very-late")], 26 * MIN);
    expect(alerts).toHaveLength(1);
    expect(notes).toHaveLength(1);
    expect(owner).toHaveLength(1);
  });

  test("an ended shell is forgotten, so a new shell with the same id alerts again; a failed alert is retried", async () => {
    const { w, alerts } = watch();
    await w.step("m1", [shell("late")], 11 * MIN);
    await w.step("m1", [], 12 * MIN);
    await w.step("m1", [shell("late")], 13 * MIN);
    expect(alerts).toHaveLength(2);
    let fail = true;
    const logs: string[] = [];
    const w2 = new ShellWatch({ alert: () => { if (fail) throw new Error("disk full"); return "al-1"; }, idle: () => false, note: async () => {}, notifyOwner: async () => {}, log: (l) => logs.push(l) });
    await w2.step("m1", [shell("late")], 11 * MIN);
    expect(logs[0]).toContain("disk full");
    fail = false;
    await w2.step("m1", [shell("late")], 12 * MIN);
    expect(logs).toHaveLength(1);
  });
});
