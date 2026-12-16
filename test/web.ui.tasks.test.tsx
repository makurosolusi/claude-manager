import { describe, expect, test } from "bun:test";
import { passedText } from "../src/web/lib/tasks.analytics.ts";
import { tasksSummary } from "../src/web/lib/tasks.view.ts";
import { mergeOverview } from "../src/web/lib/work.overview.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";

const items = (...s: string[]) => s.map((status, i) => ({ id: i + 1, status })) as never[];

describe("tasks and work overview (phase C)", () => {
  test("the summary names the count, the blocked ones and the first task to review", () => {
    expect(tasksSummary(items("todo", "blocked", "review", "done"), undefined)).toBe("4 tasks · 1 blocked · review T-3");
    expect(tasksSummary(items("todo"), undefined)).toBe("1 task");
    expect(tasksSummary([], undefined)).toBe("0 tasks");
  });
  test("the counts of the whole filter win over the page, and cancelled tasks do not count", () => {
    const counts = { backlog: 0, todo: 5, in_progress: 1, review: 0, done: 2, blocked: 0, cancelled: 9 };
    expect(tasksSummary(items("todo"), counts as never)).toBe("8 tasks");
  });
  test("runs read as counts that passed", () => {
    expect(passedText(0, 2)).toBe("0 of 2 runs passed");
    expect(passedText(50, 2)).toBe("1 of 2 runs passed");
    expect(passedText(100, 1)).toBe("1 of 1 run passed");
  });
  test("an unnamed local manager shows its persona and project, not an id slice", () => {
    const m = { id: "0aaec48d-4a2a", name: null, agent: "manager", cwd: "/work/shop-web", board: null } as unknown as ManagerRow;
    const name = mergeOverview([m], [])[0]!.name;
    expect(name).toContain("shop-web");
    expect(name).not.toContain("0aaec48d");
    expect(mergeOverview([{ ...m, name: "Shop chat" } as ManagerRow], [])[0]!.name).toBe("Shop chat");
  });
});
