import { expect, test } from "bun:test";
import { INJECT_MAX_CHARS, summaryFor } from "../src/brain/brain.inject.ts";
import { BRAIN_BUDGET, type GlobalBrain, type MemoryItem } from "../src/brain/brain.memory.types.ts";
import { BRAIN_SECTIONS, emptyBrain } from "../src/brain/brain.types.ts";
import { useTempHome } from "./test.home.ts";

// Pins what a session start may inject: a change that grows the brain's share of the context has to change this test.
useTempHome();
const NOW = Date.parse("2026-12-01T00:00:00.000Z");
const AT = new Date(NOW).toISOString();
const filler = (n: number) => `note ${n}: ${"keep the build green and the tests honest ".repeat(6)}`.slice(0, 280);

test("the injection budgets stay at or under their pinned caps", () => {
  expect(BRAIN_BUDGET.total).toBeLessThanOrEqual(3600);
  expect(BRAIN_BUDGET.global).toBeLessThanOrEqual(1000);
  expect(BRAIN_BUDGET.project).toBeLessThanOrEqual(1600);
  expect(BRAIN_BUDGET.device).toBeLessThanOrEqual(600);
  expect(INJECT_MAX_CHARS).toBeLessThanOrEqual(6000);
});

test("300 notes give a start summary of at most 6000 characters", () => {
  const b = emptyBrain();
  let id = 0;
  for (let i = 0; i < 150; i++) {
    const s = BRAIN_SECTIONS[i % BRAIN_SECTIONS.length]!;
    b.sections[s].push({ id: `b${++id}`, text: filler(id), src: i % 3 ? "update" : "owner", at: AT });
  }
  b.seq = id;
  const items: MemoryItem[] = Array.from({ length: 150 }, (_, i) => ({
    id: `g${i + 1}`, text: filler(1000 + i), scope: "global", pinned: false, createdAt: AT, uses: i, source: { by: "owner" },
    approval: { by: "owner", at: AT, via: "cli" },
  }));
  const global: GlobalBrain = { version: 1, seq: 150, items, candidates: [] };
  const s = summaryFor(b, { source: "startup", path: "/tmp/brain.md", global, usage: {}, now: NOW });
  expect(s).toContain("note 1"); // something was injected
  expect(s.length).toBeLessThanOrEqual(6000);
});
