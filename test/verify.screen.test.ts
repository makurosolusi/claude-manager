import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildRecord, resolveLooks, resolveReviews } from "../src/commands/hook.verify.record.ts";
import { GATE_REASON_MAX, openRecords, stopGate, traceEvents } from "../src/verify/verify.gate.ts";
import { labelOf } from "../src/verify/verify.label.ts";
import { markVerified } from "../src/verify/verify.ok.ts";
import { changesScreen } from "../src/verify/verify.screen.ts";
import { readRecord, writeRecord } from "../src/verify/verify.store.ts";
import { ALERT_TEXT_MAX, type ReportRecord } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";
import { bunOut, type Step, writeTranscript } from "./verify.fixture.ts";

const ctx = useTempHome();
const KEY = "m1";
const T0 = Date.parse("2026-12-25T06:00:00.000Z");
const RID = "r-aaaa1111";

function rec(o: Partial<ReportRecord> = {}): ReportRecord {
  const r: ReportRecord = {
    v: 1, rid: RID, key: KEY, agentId: "aaaa1111bb", role: "coder", model: "claude-sonnet-5-5", cwd: "/w", at: new Date(T0).toISOString(),
    status: "DONE", briefHash: "0", files: ["/w/src/a.tsx"], commits: [], risk: { level: "low", reasons: [] },
    checks: [{ claim: { kind: "tests", text: "tests pass" }, verdict: "verified" }], shape: { chars: 100, reshaped: false },
    need: "verify", screen: true, spot: false, blocks: 0, mgrOffset: 0, label: "", ...o,
  };
  writeRecord(r);
  return r;
}
const CONTRADICTED: ReportRecord["checks"] = [{ claim: { kind: "tests", text: "tests pass" }, verdict: "contradicted" }];
const mgr = (steps: Step[], append = false) => writeTranscript(join(ctx.app, "mgr.jsonl"), steps, "claude-opus-5-5", append);
const open = (transcript: string | null, reply = "") => openRecords(KEY, { transcript, reply, now: T0 + 60_000 }).map((r) => r.rid);
const diff: Step = { bash: "git diff", out: "diff --git a/src/a.tsx b/src/a.tsx\n@@ -1 +1 @@" };
const tests: Step = { bash: "bun test src/a.tsx", out: bunOut(3) };
const shot: Step = { read: "/tmp/shots/card-280.png" };
const stored = (rid = RID) => readRecord(KEY, rid)!;

describe("which work has a screen", () => {
  test.each([
    ["/w/src/a.tsx", true], ["/w/app/page.vue", true], ["/w/styles/a.scss", true], ["src/index.html", true],
    ["/w/test/a.tsx", false], ["/w/src/a.test.tsx", false], ["/w/src/a.stories.tsx", false], ["/w/docs/mock.html", false],
    ["/w/src/a.ts", false], ["/w/README.md", false], ["/tmp/scratch/a.html", false],
    ["/w/src/app/docs/page.tsx", true], ["/w/src/app/stories/page.tsx", true], ["/w/src/fixtures/list.tsx", true],
    ["/w/doc/a.html", false], ["/w/stories/a.tsx", false], ["/w/fixtures/a.html", false], ["/w/src/__tests__/a.tsx", false],
  ])("%s -> %p", (file, screen) => expect(changesScreen([file], "/w", "DONE")).toBe(screen));

  test("a FAILED or BLOCKED report has no screen need", () => {
    for (const status of ["FAILED", "BLOCKED"] as const) expect(changesScreen(["/w/a.tsx"], "/w", status)).toBe(false);
    expect(changesScreen(["/w/a.tsx"], "/w", null)).toBe(true);
  });

  test("buildRecord marks a UI report and asks to verify it; a test-only report needs nothing", () => {
    const build = (file: string) => {
      const path = writeTranscript(join(ctx.app, "w.jsonl"), [{ brief: "x" }, { edit: file }, tests]);
      return buildRecord({ key: KEY, agentId: "cccc3333dd", role: "coder", cwd: "/w", report: "STATUS: DONE\nok", events: traceEvents(path, 0), mgrOffset: 0, overflow: "", reshaped: false, now: new Date(T0) }, () => true);
    };
    const ui = build("/w/src/a.tsx");
    expect([ui.screen, ui.need]).toEqual([true, "verify"]);
    expect(ui.label).toContain("needs: screen");
    expect("screen" in build("/w/test/a.test.tsx")).toBe(false);
  });
});

describe("what clears the screen need", () => {
  test("a diff, a test run or verify ok does not; a picture opened after the report does", () => {
    rec();
    const path = mgr([diff, tests]);
    expect(open(path)).toEqual([RID]);
    expect(() => markVerified(RID, "bun test: 3 pass", KEY)).toThrow("open a screenshot");
    mgr([shot], true);
    expect(open(path)).toEqual([]);
    expect(stored().resolved?.how).toBe("check");
  });

  test("a picture opened before the report, a failed Read and a non-picture do not count", () => {
    const path = mgr([shot]);
    rec({ mgrOffset: Bun.file(path).size });
    mgr([{ read: "/tmp/gone.png", fail: true }, { read: "/w/src/a.tsx" }], true);
    expect(open(path)).toEqual([RID]);
  });

  test("one look clears every earlier UI report, also one past the read budget; a later report stays", () => {
    const path = mgr([{ text: "x".repeat(5000) }]);
    const afterOld = Bun.file(path).size;
    mgr([shot], true);
    rec({ rid: "r-old00000", agentId: "old00000x", mgrOffset: 0 });
    rec({ mgrOffset: afterOld });
    rec({ rid: "r-new00000", agentId: "new00000x", mgrOffset: Bun.file(path).size });
    const budget = Bun.file(path).size - afterOld;
    expect(openRecords(KEY, { transcript: path, reply: "", now: T0 + 60_000, budget }).map((r) => r.rid)).toEqual(["r-new00000"]);
    expect(stored("r-old00000").resolved?.how).toBe("check");
  });

  test("a report further back than the budget is cleared by a picture opened at the end of the file", () => {
    rec();
    const path = mgr([{ text: "x".repeat(5000) }, shot]);
    expect(openRecords(KEY, { transcript: path, reply: "", now: T0 + 60_000, budget: 2000 })).toEqual([]);
    expect(stored().resolved?.how).toBe("check");
  });

  test("[unverified r-…] still clears it", () => {
    rec();
    expect(open(null, `Done, [unverified ${RID}]`)).toEqual([]);
    expect(stored().resolved?.how).toBe("labelled-unverified");
  });

  test("a record without the field is cleared by its diff as before", () => {
    rec({ screen: undefined, risk: { level: "high", reasons: ["data"] } });
    expect(open(mgr([diff]))).toEqual([]);
    expect(stored().resolved?.how).toBe("diff");
    expect(stored().cleared).toBeUndefined();
  });
});

describe("after the gate gave up (owner-notified)", () => {
  const notified = (o: Partial<ReportRecord> = {}) => rec({ blocks: 2, resolved: { how: "owner-notified", at: new Date(T0).toISOString(), ref: "stop-gate" }, ...o });

  test("a later look or check turns it into a real clearing; without one it stays as it was and never blocks", () => {
    notified();
    notified({ rid: "r-bbbb2222", agentId: "bbbb2222cc", screen: undefined, risk: { level: "high", reasons: ["data"] } });
    expect(open(mgr([{ text: "Done." }]))).toEqual([]);
    expect(stored().resolved?.how).toBe("owner-notified");
    expect(open(mgr([shot, diff], true))).toEqual([]);
    expect(stored().resolved?.how).toBe("check");
    expect(stored("r-bbbb2222").resolved?.how).toBe("diff");
  });

  test("one need met is noted and it stays owner-notified; verify ok is taken too", () => {
    notified({ checks: CONTRADICTED });
    expect(open(mgr([shot]))).toEqual([]);
    expect(stored()).toMatchObject({ resolved: { how: "owner-notified" }, cleared: { screen: { how: "check" } } });
    expect(markVerified(RID, "bun test: 3 pass", KEY).resolved?.how).toBe("manager-ok");
  });

  test("a tester's look upgrades it", () => {
    notified();
    const path = writeTranscript(join(ctx.app, "t.jsonl"), [shot]);
    const r = rec({ rid: "r-cccc3333", agentId: "cccc3333dd", role: "tester", screen: undefined, need: "none" });
    resolveLooks(r, `Test ${RID}`, "STATUS: DONE\nPASS", traceEvents(path, 0));
    expect(stored().resolved?.how).toBe("review");
  });
});

describe("two needs", () => {
  test("a picture alone does not clear a contradicted claim; the picture stays noted until a check passes", () => {
    rec({ checks: CONTRADICTED });
    const path = mgr([shot]);
    expect(open(path)).toEqual([RID]);
    expect(stored().cleared?.screen?.how).toBe("check");
    rec({ ...stored(), mgrOffset: Bun.file(path).size }); // the earlier look is out of reach: only the note remains
    mgr([tests], true);
    expect(open(path)).toEqual([]);
    expect(stored().resolved?.how).toBe("check");
  });

  test("a diff or verify ok clears only the other need", () => {
    rec({ risk: { level: "high", reasons: ["auth"] } });
    const path = mgr([diff]);
    expect(open(path)).toEqual([RID]);
    expect(stored().cleared?.other?.how).toBe("diff");
    mgr([shot], true);
    expect(open(path)).toEqual([]);
    expect(stored().resolved?.how).toBe("diff");
    rec({ checks: CONTRADICTED });
    expect(markVerified(RID, "bun test: 3 pass", KEY).resolved).toBeUndefined();
    expect(stored().cleared?.other?.how).toBe("manager-ok");
  });
});

describe("a reviewer's or tester's own look", () => {
  const review = (o: { role?: string; brief?: string; report?: string; look?: boolean }) => {
    const report = o.report ?? "STATUS: DONE\nAPPROVE. PASS/FAIL/NOT RUN: all pass, 0 FAIL";
    const path = writeTranscript(join(ctx.app, "rv.jsonl"), [{ brief: o.brief ?? `Review ${RID}` }, ...(o.look === false ? [diff] : [shot])]);
    const events = traceEvents(path, 0);
    const brief = events.find((e) => e.kind === "brief")!;
    const r = { ...rec({ rid: "r-bbbb2222", agentId: "bbbb2222cc", role: o.role ?? "reviewer", model: "claude-opus-5-5", screen: undefined, need: "none" }), status: "DONE" as const };
    resolveReviews(r, "text" in brief ? brief.text : "");
    resolveLooks(r, "text" in brief ? brief.text : "", report, events);
    return stored();
  };

  test("counts with the cited rid, for reviewer and tester", () => {
    for (const role of ["reviewer", "tester"]) {
      rec();
      expect(review({ role }).resolved).toMatchObject({ how: "review", ref: "r-bbbb2222" });
    }
  });

  test.each([
    ["no rid in the brief", { brief: "Review the card" }],
    ["no picture", { look: false }],
    ["another role", { role: "debugger" }],
    ["changes required", { report: "STATUS: DONE\nCHANGES REQUIRED" }],
    ["a failed item", { report: "STATUS: DONE\nFAIL: the pager overflows" }],
    ["FAILED item", { report: "STATUS: DONE\n280 px: FAILED" }],
    ["screen not run", { report: "STATUS: DONE\nUI: NOT RUN" }],
    ["a failure count", { report: "STATUS: DONE\nPASS 3, FAIL 2" }],
  ])("does not count: %s", (_name, o) => {
    rec();
    const r = review(o);
    expect(r.resolved).toBeUndefined();
    expect(r.cleared?.screen).toBeUndefined();
  });

  test.each(["PASS 5, FAIL 0", "no FAIL", "0 FAIL, 0 NOT RUN", "FAILED: 0", "PASS/FAIL/NOT RUN: every item passes"])("counts: %s", (line) => {
    rec();
    expect(review({ report: `STATUS: DONE\n${line}` }).resolved?.how).toBe("review");
  });

  test("covers older screen reports too, only their screen need; a newer one stays", () => {
    const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
    rec({ rid: "r-old00000", agentId: "old00000x", at: at(-10) });
    rec({ rid: "r-old11111", agentId: "old11111x", at: at(-5), checks: CONTRADICTED });
    rec({ rid: "r-new00000", agentId: "new00000x", at: at(5) });
    rec();
    review({});
    expect(stored("r-old00000").resolved?.how).toBe("review");
    expect(stored("r-old11111").cleared).toEqual({ screen: expect.objectContaining({ ref: "r-bbbb2222" }) });
    expect(stored("r-old11111").resolved).toBeUndefined();
    expect(stored("r-new00000").resolved).toBeUndefined();
  });

  test("does not clear a contradicted claim on its own", () => {
    rec({ checks: CONTRADICTED, model: "claude-opus-5-5" }); // same family: the review itself does not count
    const r = review({});
    expect(r.resolved).toBeUndefined();
    expect(r.cleared?.screen?.how).toBe("review");
  });
});

describe("label and block reason", () => {
  test("name the screen, within their limits", () => {
    const both = rec({ checks: CONTRADICTED, risk: { level: "high", reasons: ["auth", "data", "release", "secrets"] } });
    expect(labelOf(both)).toContain("needs: diff|check|review + screen");
    expect(labelOf(both).length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
    for (const checks of [CONTRADICTED, []]) {
      rec({ checks, blocks: 0 });
      const { block } = stopGate(KEY, { transcript: null, reply: "Done.", inFlight: "", now: T0 + 60_000 });
      expect(block).toContain("look at the changed screen (screenshot) and compare it with the standard pattern");
      expect(block!.includes("diff or tests")).toBe(checks.length > 0);
      expect(block).toContain(RID);
      expect(block!.length).toBeLessThanOrEqual(GATE_REASON_MAX);
    }
  });

  test("the gate's block count does not lose a noted clearing", () => {
    rec({ checks: CONTRADICTED });
    stopGate(KEY, { transcript: mgr([shot]), reply: "Done.", inFlight: "", now: T0 + 60_000 });
    expect(stored()).toMatchObject({ blocks: 1, cleared: { screen: { how: "check" } } });
  });
});
