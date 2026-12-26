import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleepNoticeText, sleepNotifier, starterOf, type SleepWindow } from "../src/host/sleep.notice.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { clockOf } from "../src/policy/policy.sleep.ts";
import type { SleepEvent } from "../src/policy/sleep.events.ts";
import { realPath } from "../src/storage/path.real.ts";

// The live sleep notice: each sleep change reaches the live managers it covers once, as an app turn.

const root = realPath(mkdtempSync(join(tmpdir(), "sleep-notice-")));
const proj = join(root, "proj"), other = join(root, "other");
mkdirSync(join(proj, "sub"), { recursive: true });
mkdirSync(other, { recursive: true });

const UNTIL = "2026-12-19T23:30:00.000Z";
const ev = (action: SleepEvent["action"], by = "dashboard", at = "2026-12-19T15:00:00.000Z"): SleepEvent =>
  ({ id: crypto.randomUUID(), at, action, by, reason: "", ...(action === "off" ? {} : { until: UNTIL }) });
const rec = (id: string, cwd: string, pid: number | null = 100, callName?: string) =>
  ({ id, cwd, pid, ...(callName ? { callName } : {}) }) as ManagerRecord;

function harness(window: SleepWindow | null, list: ManagerRecord[], o: { paused?: string[]; fail?: string[] } = {}) {
  const sent: { id: string; text: string }[] = [];
  const logs: string[] = [];
  const notify = sleepNotifier({
    managers: () => list, window: () => window, log: (l) => logs.push(l), paused: (id) => !!o.paused?.includes(id),
    send: async (id, text) => {
      if (o.fail?.includes(id)) throw new Error("child gone");
      sent.push({ id, text });
    },
  });
  return { notify, sent, logs };
}

describe("sleepNoticeText", () => {
  test("on, extend, off and the timer end each say what changed", () => {
    expect(sleepNoticeText(ev("on"), "owner")).toBe(
      `[claude-manager] The owner turned sleep mode ON until ${clockOf(UNTIL)} (started by owner): don't ask him anything; decide reversible steps yourself, queue the rest, write a sleep report before you stop.`);
    expect(sleepNoticeText(ev("extend"), "manager fox")).toContain(`extended until ${clockOf(UNTIL)} (by manager fox)`);
    expect(sleepNoticeText(ev("off"), "owner")).toBe(
      "[claude-manager] The owner turned sleep mode OFF: he is awake; send him the sleep report summary and ask what is queued.");
    expect(sleepNoticeText(ev("expire"), "owner")).toContain(`ended on its own at ${clockOf(UNTIL)}`);
  });

  test("the starter is the owner unless a manager made the change", () => {
    const list = [rec("abcdef1234567890", proj, 1, "fox")];
    expect(starterOf("cli", list)).toBe("owner");
    expect(starterOf("dashboard", list)).toBe("owner");
    expect(starterOf("manager:abcdef1234567890", list)).toBe("manager fox");
    expect(starterOf("manager:0123456789abcdef", list)).toBe("a manager that is gone");
  });
});

describe("sleepNotifier", () => {
  test("an all-sessions sleep tells every live manager, skipping stopped ones", async () => {
    const h = harness({ projectDir: proj, scope: "all" }, [rec("a", proj), rec("b", other), rec("c", proj, null)]);
    expect(await h.notify(ev("on"))).toEqual(["a", "b"]);
    expect(h.sent.every((s) => s.text.includes("sleep mode ON"))).toBe(true);
  });

  test("a sleep without a scope reads as all sessions", async () => {
    const h = harness({ projectDir: proj }, [rec("a", proj), rec("b", other)]);
    expect(await h.notify(ev("off"))).toEqual(["a", "b"]);
  });

  test("a project-scoped sleep tells only that project's managers, a subfolder included", async () => {
    const h = harness({ projectDir: proj, scope: "managers" }, [rec("a", proj), rec("b", other), rec("s", join(proj, "sub"))]);
    expect(await h.notify(ev("on"))).toEqual(["a", "s"]);
  });

  test("a chat that goes on in a listed chat is not told; once that chat is gone it is", async () => {
    const replaced = { ...rec("a", proj), continuedIn: "b" };
    const both = harness({ projectDir: proj }, [replaced, rec("b", proj)]);
    expect(await both.notify(ev("on"))).toEqual(["b"]);
    const alone = harness({ projectDir: proj }, [replaced]);
    expect(await alone.notify(ev("on"))).toEqual(["a"]);
  });

  test("one notice per change: the same event again is dropped, a later change goes out", async () => {
    const h = harness({ projectDir: proj, scope: "all" }, [rec("a", proj)]);
    const on = ev("on");
    expect(await h.notify(on)).toEqual(["a"]);
    expect(await h.notify({ ...on, id: "again" })).toEqual([]);
    expect(await h.notify(ev("off", "cli", "2026-12-19T16:00:00.000Z"))).toEqual(["a"]);
    expect(h.sent).toHaveLength(2);
  });

  test("the manager that made the change and a budget-paused one are not told", async () => {
    const h = harness({ projectDir: proj, scope: "all" }, [rec("a", proj), rec("b", proj), rec("c", proj)], { paused: ["c"] });
    expect(await h.notify(ev("on", "manager:a"))).toEqual(["b"]);
    expect(h.sent[0]!.text).toContain("(started by manager Max)");
    expect(h.logs.some((l) => l.includes("manager c") && l.includes("budget-paused"))).toBe(true);
  });

  test("a failed send is logged and the rest are still told", async () => {
    const h = harness({ projectDir: proj, scope: "all" }, [rec("a", proj), rec("b", proj)], { fail: ["a"] });
    expect(await h.notify(ev("expire", "auto"))).toEqual(["b"]);
    expect(h.logs.some((l) => l.includes("manager a") && l.includes("child gone"))).toBe(true);
  });

  test("no window or an unreadable config tells nobody and is logged", async () => {
    const none = harness(null, [rec("a", proj)]);
    expect(await none.notify(ev("on"))).toEqual([]);
    expect(none.logs).toHaveLength(1);
    const logs: string[] = [];
    const broken = sleepNotifier({ managers: () => [rec("a", proj)], send: async () => undefined, log: (l) => logs.push(l), window: () => { throw new Error("bad json"); } });
    expect(await broken(ev("on"))).toEqual([]);
    expect(logs[0]).toContain("bad json");
  });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
