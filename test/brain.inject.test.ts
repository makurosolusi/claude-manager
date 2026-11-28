import { describe, expect, test } from "bun:test";
import { INJECT_MAX_CHARS, summaryFor } from "../src/brain/brain.inject.ts";
import { applyOps } from "../src/brain/brain.ops.ts";
import { BRAIN_CAPS, emptyBrain, type BrainOp } from "../src/brain/brain.types.ts";

const owner = { source: "owner" as const, now: "2026-11-28T10:00:00.000Z" };
const PATH = "/home/u/.claude-manager/brain/k/brain.md";

function brain() {
  const ops: BrainOp[] = [
    { op: "add", section: "risks", text: "pinned risk" },
    { op: "add", section: "donts", text: "never push" },
    { op: "add", section: "tasks", text: "write tests" },
    { op: "add", section: "state", text: "store done" },
    { op: "add", section: "goal", text: "ship brain" },
    { op: "add", section: "conventions", text: "unpinned convention" },
    ...Array.from({ length: 12 }, (_, i): BrainOp => ({ op: "add", section: "decisions", text: `decision ${i}` })),
    { op: "pin", id: "b1", pinned: true },
  ];
  return { ...applyOps(emptyBrain(), ops, owner).brain, etag: "e1" };
}

describe("summaryFor", () => {
  test("section order, pins, last 10 decisions, footer", () => {
    const s = summaryFor(brain(), { source: "startup", path: PATH });
    const order = ["## Goal", "## Current state", "## Open tasks", "## Don'ts", "## Pinned", "## Last 10 decisions"].map((h) => s.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(s).toContain("- pinned risk");
    expect(s).not.toContain("unpinned convention");
    expect(s).not.toContain("decision 1\n");
    expect(s).toContain("decision 2");
    expect(s).toContain("decision 11");
    expect(s).not.toContain("<!--");
    expect(s.endsWith(`Full brain: ${PATH} (read it before big decisions)`)).toBe(true);
  });

  test("resume with an unchanged etag is empty; other sources still inject", () => {
    const b = brain();
    expect(summaryFor(b, { source: "resume", lastInjectedEtag: "e1", path: PATH })).toBe("");
    expect(summaryFor(b, { source: "resume", lastInjectedEtag: "e0", path: PATH })).not.toBe("");
    expect(summaryFor(b, { source: "compact", lastInjectedEtag: "e1", path: PATH })).not.toBe("");
  });

  test("empty brain injects nothing", () => {
    expect(summaryFor(emptyBrain(), { source: "startup", path: PATH })).toBe("");
  });

  test("never exceeds the cap and keeps the footer", () => {
    const long = (i: number) => `${i} ${"z".repeat(BRAIN_CAPS.itemChars - 4)}`;
    const ops: BrainOp[] = [
      ...Array.from({ length: 30 }, (_, i): BrainOp => ({ op: "add", section: "tasks", text: long(i) })),
      ...Array.from({ length: 15 }, (_, i): BrainOp => ({ op: "add", section: "donts", text: long(i) })),
    ];
    const b = applyOps(emptyBrain(), ops, owner).brain;
    const s = summaryFor(b, { source: "startup", path: PATH });
    expect(s.length).toBeLessThanOrEqual(INJECT_MAX_CHARS);
    expect(s.length).toBeGreaterThan(INJECT_MAX_CHARS - BRAIN_CAPS.itemChars - 200);
    expect(s).toContain("(summary truncated)");
    expect(s).toContain(`Full brain: ${PATH}`);
  });
});
