import { describe, expect, test } from "bun:test";
import {
  DRIVE_GAP_MIN, DRIVE_IDLE_MIN, DRIVE_MAX_NO_PROGRESS, DRIVE_MAX_PER_DAY, driveDecision, driveWakeText, drivable, emptyDriveState, nextGapMs, taskSig,
  type DriveInput, type DriveState, type DriveTask,
} from "../src/host/drive.rules.ts";

const MIN = 60_000;
const NOW = Date.parse("2026-12-18T10:00:00.000Z"); // test-only clock
const task = (id: number, o: Partial<DriveTask> = {}): DriveTask => ({ id, extId: null, title: `task ${id}`, status: "todo", priority: 2, updatedAt: id, assignee: null, ...o });
const input = (o: Partial<DriveInput> = {}): DriveInput => ({
  mode: "chat", unattended: false, status: "waiting", exitReason: null, ownerCut: false, lastEventAt: NOW - DRIVE_IDLE_MIN * MIN, waiting: false,
  lastTurnOk: true, restarts: 0, paused: false, enabled: true, tasks: [task(1)], ...o,
});
const why = (m: DriveInput, s: DriveState = emptyDriveState(), now = NOW) => {
  const d = driveDecision(m, s, now);
  return d.wake ? "wake" : d.why;
};

describe("driveDecision: every trigger condition", () => {
  test("wakes an idle waiting manager with an open task", () => expect(why(input())).toBe("wake"));
  test("wakes a suspended manager the idle reaper stopped", () => expect(why(input({ status: "suspended", exitReason: "reaped" }))).toBe("wake"));
  test("off when drive or autopilot is off", () => expect(why(input({ enabled: false }))).toBe("off"));
  test("terminal and job managers are excluded", () => {
    expect(why(input({ mode: "terminal" }))).toBe("not-a-chat-manager");
    expect(why(input({ unattended: true }))).toBe("not-a-chat-manager");
  });
  test("working, and suspended for any reason but the reaper, are left alone", () => {
    expect(why(input({ status: "working" }))).toBe("not-resting");
    expect(why(input({ status: "suspended", exitReason: "owner" }))).toBe("not-resting");
    expect(why(input({ status: "suspended", exitReason: "crash" }))).toBe("not-resting");
  });
  test("the owner's cut holds Drive", () => expect(why(input({ ownerCut: true }))).toBe("owner-cut"));
  test("needs the idle time since the last event", () => {
    expect(why(input({ lastEventAt: NOW - DRIVE_IDLE_MIN * MIN + 1 }))).toBe("not-idle");
    expect(why(input({ lastEventAt: null }))).toBe("not-idle");
  });
  test("workers, approvals or a timer pending mean it is not stuck", () => expect(why(input({ waiting: true }))).toBe("waiting"));
  test("a failed last turn, a crash loop and a budget pause skip it", () => {
    expect(why(input({ lastTurnOk: false }))).toBe("last-turn-failed");
    expect(why(input({ restarts: 1 }))).toBe("crash-loop");
    expect(why(input({ paused: true }))).toBe("budget-paused");
  });
  test("no drivable task: none, review, blocked, backlog, done, or owner-assigned", () => {
    for (const tasks of [[], [task(1, { status: "review" })], [task(1, { status: "blocked" })], [task(1, { status: "backlog" })], [task(1, { status: "done" })], [task(1, { assignee: "owner" })]]) {
      expect(why(input({ tasks }))).toBe("no-open-tasks");
    }
  });
  test("an owner-assigned task is skipped but the others still drive", () => {
    const d = driveDecision(input({ tasks: [task(1, { assignee: "owner" }), task(2, { status: "in_progress" })] }), emptyDriveState(), NOW);
    expect(d.wake && d.tasks.map((t) => t.id)).toEqual([2]);
    expect(drivable([task(1, { assignee: "coder" })])).toHaveLength(1);
  });
});

describe("caps", () => {
  const woke = (o: Partial<DriveState> = {}): DriveState => ({ day: "2026-12-18", count: 1, noProgress: 0, sigAtWake: taskSig([task(1)]), nextAt: NOW + DRIVE_GAP_MIN * MIN, ...o });

  test("the gap holds until nextAt and reports it", () => {
    expect(driveDecision(input(), woke(), NOW)).toEqual({ wake: false, why: "gap", nextAt: NOW + DRIVE_GAP_MIN * MIN });
    expect(why(input(), woke(), NOW + DRIVE_GAP_MIN * MIN)).toBe("wake");
  });

  test("the gap doubles per fruitless wake: 20, 40, 80 minutes", () => {
    expect([0, 1, 2].map((n) => nextGapMs(n) / MIN)).toEqual([20, 40, 80]);
  });

  test("an unchanged task list counts as no progress, a changed one resets it", () => {
    const same = driveDecision(input(), woke({ noProgress: 1, nextAt: 0 }), NOW);
    expect(same.wake && same.noProgress).toBe(2);
    const changed = driveDecision(input({ tasks: [task(1, { updatedAt: 99 })] }), woke({ noProgress: 2, nextAt: 0 }), NOW);
    expect(changed.wake && changed.noProgress).toBe(0);
  });

  test("after 3 wakes with no progress Drive stops until the list changes", () => {
    const stuck = woke({ noProgress: DRIVE_MAX_NO_PROGRESS - 1, nextAt: 0 });
    expect(why(input(), stuck, NOW + 24 * 60 * MIN)).toBe("no-progress");
    expect(why(input({ tasks: [task(1), task(2)] }), stuck, NOW + 24 * 60 * MIN)).toBe("wake");
  });

  test("at most 12 a day per manager; a new day starts over", () => {
    const full = woke({ count: DRIVE_MAX_PER_DAY, nextAt: 0, sigAtWake: null });
    expect(why(input(), full)).toBe("daily-cap");
    expect(why(input(), woke({ count: DRIVE_MAX_PER_DAY - 1, nextAt: 0, sigAtWake: null }))).toBe("wake");
    expect(why(input(), full, NOW + 24 * 60 * MIN)).toBe("wake");
  });
});

describe("driveWakeText", () => {
  test("says it is an app reminder, not an owner order, and how to park owner tasks", () => {
    const text = driveWakeText([task(12, { extId: "3", title: "Ship  it", status: "in_progress" })]);
    expect(text).toContain("not an owner order");
    expect(text).toContain("T-12 (#3) Ship it [in progress]");
    expect(text).toContain('TaskUpdate it with owner "owner"');
    expect(text).toContain("owner_question with task T-n");
    expect(text).not.toContain("Finished but not closed");
  });
  test("open tasks and finished requests are named apart; a finished one drives though it is in review", () => {
    const tasks = [task(1), task(2, { status: "review", finished: true }), task(3, { status: "review", finished: true })];
    expect(drivable(tasks).map((t) => t.id)).toEqual([1, 2, 3]);
    const text = driveWakeText(tasks);
    expect(text).toContain("Next: T-1 ");
    expect(text).toContain("Finished but not closed: T-2 ");
    expect(text).toContain("owner_question with that task's number");
  });
  test("names at most 3 steps in review and counts the rest", () => {
    const text = driveWakeText([task(12, { title: "Title", status: "review", finished: true, steps: [13, 14, 15, 16, 17] })]);
    expect(text).toContain("T-12 Title (steps in review: T-13, T-14, T-15 +2). Close its steps in review first.");
    expect(driveWakeText([task(12, { status: "review", finished: true })])).not.toContain("steps in review");
  });
  test("lists at most 5 tasks and counts the rest", () => {
    const text = driveWakeText([1, 2, 3, 4, 5, 6, 7].map((i) => task(i)));
    expect(text).toContain("T-5 ");
    expect(text).not.toContain("T-6 ");
    expect(text).toContain("(+2 more)");
  });
});
