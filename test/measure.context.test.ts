import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { beatDir } from "../src/policy/heartbeat.ts";
import { REPORT_CAP_CHARS } from "../src/verify/verify.types.ts";
import { finalReport, liveCounters, replay, reportCost, stats, tokens, workerTranscripts } from "../scripts/measure.context.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

const assistant = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
/** A worker transcript whose last assistant text is `report` (test-only fixture). */
function transcript(name: string, report: string, session = "s1"): string {
  const dir = join(ctx.claude, "projects", "-p", session, "subagents");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `agent-${name}.jsonl`);
  writeFileSync(path, [assistant("working"), JSON.stringify({ type: "user", message: { content: "ok" } }), assistant(report), "{torn"].join("\n"));
  return path;
}

describe("stats and tokens", () => {
  test("median and p95 by nearest rank; zeros for none; tokens are chars/4 rounded up", () => {
    expect(stats([])).toEqual({ count: 0, median: 0, p95: 0, total: 0 });
    expect(stats(Array.from({ length: 100 }, (_, i) => i + 1))).toEqual({ count: 100, median: 50, p95: 95, total: 5050 });
    expect([tokens(0), tokens(1), tokens(4), tokens(5)]).toEqual([0, 1, 1, 2]);
  });
});

describe("replay on transcripts", () => {
  test("finalReport is the last assistant text, skipping a torn trailing line", () => {
    expect(finalReport(transcript("a", "STATUS: DONE: all good"))).toBe("STATUS: DONE: all good");
  });

  test("a short report costs the label on top; an oversized one is capped, so after is far below before", () => {
    const small = reportCost("x".repeat(400));
    expect(small.overflow).toBe(false);
    expect(small.after).toBeGreaterThan(small.before);
    const big = reportCost("y".repeat(REPORT_CAP_CHARS * 4));
    expect(big.overflow).toBe(true);
    expect(big.before).toBe(REPORT_CAP_CHARS);
    expect(big.after).toBeLessThan(big.before / 2 + 100);
  });

  test("replay counts every report, the overflow rate and the session start injection of a brain", () => {
    transcript("a", "z".repeat(400));
    transcript("b", "z".repeat(REPORT_CAP_CHARS + 1000), "s2");
    const brain = emptyBrain();
    brain.sections.goal = [{ id: "b1", text: "Ship it", src: "owner", at: new Date().toISOString() }]; // real clock: summaryFor drops notes older than 120d
    writeBrain("proj-a", brain, readBrain("proj-a").etag);
    const r = replay(join(ctx.claude, "projects"), 10);
    expect(r.reports.before.count).toBe(2);
    expect(r.reports.overflowRate).toBe(0.5);
    expect(r.reports.before.total).toBe(100 + 875);
    expect(r.sessionStart.count).toBe(1);
    expect(r.sessionStart.median).toBeGreaterThan(0);
  });

  test("workerTranscripts honours max and an absent directory", () => {
    transcript("a", "one");
    transcript("b", "two", "s2");
    expect(workerTranscripts(join(ctx.claude, "projects"), 1)).toHaveLength(1);
    expect(workerTranscripts(join(ctx.home, "nope"), 5)).toEqual([]);
  });
});

describe("live counters", () => {
  test("count only what is at or after the window start: gate continues, reshapes, overflow, alerts and owner pings", () => {
    const dir = join(appDir(), "verify", "k1");
    mkdirSync(dir, { recursive: true });
    const rec = (at: string, blocks: number, shape: object) => JSON.stringify({ at, blocks, shape });
    writeFileSync(join(dir, "r-aaaaaaaa.json"), rec("2026-12-12T10:00:00Z", 2, { reshaped: true, overflow: "x" }));
    writeFileSync(join(dir, "r-bbbbbbbb.json"), rec("2026-12-12T11:00:00Z", 1, {}));
    writeFileSync(join(dir, "r-cccccccc.json"), rec("2026-12-01T00:00:00Z", 9, { reshaped: true }));
    mkdirSync(beatDir("k1"), { recursive: true });
    const t = (iso: string) => Date.parse(iso);
    appendFileSync(join(beatDir("k1"), "_alerts.jsonl"), [
      { id: "1", at: t("2026-12-12T10:30:00Z"), kind: "watch", text: "x".repeat(40) },
      { id: "2", at: t("2026-12-02T10:30:00Z"), kind: "watch", text: "old" },
    ].map((a) => `${JSON.stringify(a)}\n`).join(""));
    mkdirSync(join(appDir(), "supervise"), { recursive: true });
    writeFileSync(join(appDir(), "supervise", "2026-12-12.jsonl"), [
      { at: "2026-12-12T10:40:00Z", step: "owner" }, { at: "2026-12-12T10:35:00Z", step: "alert" }, { at: "2026-12-03T00:00:00Z", step: "owner" },
    ].map((e) => `${JSON.stringify(e)}\n`).join(""));

    const live = liveCounters("2026-12-12T00:00:00Z", 1000);
    expect(live).toMatchObject({ reports: 2, gateContinues: 3, gateContinueTokens: 3000, reshapeTurns: 1, overflowRate: 0.5, alertLines: 1, alertTokens: 10, ownerNotifications: 1 });
    expect(liveCounters("2026-12-12T00:00:00Z").gateContinueTokens).toBeNull();
  });

  test("an empty install reads as zeros", () => {
    expect(liveCounters("2026-12-12T00:00:00Z")).toMatchObject({ reports: 0, gateContinues: 0, overflowRate: 0, alertLines: 0, ownerNotifications: 0 });
  });
});
