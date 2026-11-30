import { describe, expect, test } from "bun:test";
import { smartDefaults } from "../src/config/config.smart.ts";
import { savedNotice } from "../src/web/components/claude.statusline.tsx";
import { budgetLine } from "../src/web/lib/budget.model.ts";

// test-only fixture
const state = { level: "ok", spentTodayUsd: 4.2, limitTodayUsd: 20, perManager: {}, at: "2026-01-01T00:00:00Z" } as never;

describe("status line Undo", () => {
  test("Undo carries the etag the save returned", () => {
    expect(savedNotice("minimal", "etag-after", "standard")).toMatchObject({ undo: "standard", etag: "etag-after" });
    expect(savedNotice("standard", "x")).toEqual({ tone: "success", text: "Undone." });
  });
});

describe("budget line when global limits are off", () => {
  const b = () => smartDefaults().budget;
  test("no key: tracked, notice once a day, nothing paused", () => {
    expect(budgetLine(b(), state)).toContain("nothing is paused. One notice a day once spend passes $20");
  });
  test("saved false: nothing is paused at all", () => {
    expect(budgetLine({ ...b(), perManagerOff: true }, state)).toBe("Budget is off: nothing is paused. Spend is only tracked.");
  });
  test("per-manager limit only: those still pause", () => {
    expect(budgetLine({ ...b(), perManager: { m1: { dailyUsd: 5 } } }, state)).toContain("per-manager limits still pause");
  });
  test("global limit on: today's spend", () => {
    expect(budgetLine({ ...b(), enabled: true }, state)).toBe("Today $4.20 of $20.00");
  });
});
