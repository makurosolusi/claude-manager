import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { nodeTools } from "../src/nodes/nodes.mcp.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import { COMPLETION_RE, doneRefusal, GATE_REASON_MAX, openRecords, stopGate } from "../src/verify/verify.gate.ts";
import { listRecords, readRecord, writeManagerMeta, writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord } from "../src/verify/verify.types.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { bunOut, type Step, writeTranscript } from "./verify.fixture.ts";

const ctx = useTempHome();
const KEY = "m1";
const T0 = Date.parse("2026-12-12T06:00:00.000Z");

function rec(o: Partial<ReportRecord> = {}): ReportRecord {
  const r: ReportRecord = {
    v: 1, rid: "r-aaaa1111", key: KEY, agentId: "aaaa1111bb", role: "coder", model: "claude-sonnet-5-5", cwd: "/w", at: new Date(T0).toISOString(),
    status: "DONE", briefHash: "0", files: ["/w/src/a.ts"], commits: [], risk: { level: "high", reasons: ["data"] },
    checks: [{ claim: { kind: "tests", text: "tests pass" }, verdict: "verified" }], shape: { chars: 100, reshaped: false },
    need: "verify", spot: false, blocks: 0, mgrOffset: 0, label: "[verify r-aaaa1111]", ...o,
  };
  writeRecord(r);
  return r;
}
const mgr = (steps: Step[], append = false) => writeTranscript(join(ctx.app, "mgr.jsonl"), steps, "claude-opus-5-5", append);
const open = (transcript: string | null, reply = "") => openRecords(KEY, { transcript, reply, now: T0 + 60_000 }).map((r) => r.rid);
const diffOut = "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-a\n+b";

describe("resolutions", () => {
  test("a git diff with hunks over the record's files clears it", () => {
    rec();
    expect(open(mgr([{ bash: "git diff", out: "diff --git a/README.md b/README.md\n@@ -1 +1 @@" }]))).toEqual(["r-aaaa1111"]);
    expect(open(mgr([{ bash: "git -C /w diff", out: diffOut }], true))).toEqual([]);
    expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("diff");
  });

  test("a passing check clears it only when it matches the claim class or names its files (critic item 17)", () => {
    rec({ checks: [{ claim: { kind: "build", text: "build ok" }, verdict: "untraced" }] });
    expect(open(mgr([{ bash: "bun test", out: bunOut(3) }]))).toEqual(["r-aaaa1111"]);
    expect(open(mgr([{ bash: "bun test src/a.test.ts", out: bunOut(3), exit: 1 }], true))).toEqual(["r-aaaa1111"]);
    expect(open(mgr([{ bash: "bun run build", out: "ok" }], true))).toEqual([]);
    expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("check");
  });

  test("only manager steps after the record's mgrOffset count (critic item 4)", () => {
    const path = mgr([{ bash: "git diff", out: diffOut }]);
    rec({ mgrOffset: Bun.file(path).size });
    expect(open(path)).toEqual(["r-aaaa1111"]);
  });

  test("the read is bounded per gate pass, newest first; past the budget a record stays open with one stderr line", () => {
    const path = mgr([{ bash: "git diff", out: diffOut }, { text: "x".repeat(5000) }]);
    rec({ rid: "r-old00000", agentId: "old00000x", mgrOffset: 0 });
    const lines: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => (lines.push(String(s)), true));
    try {
      expect(openRecords(KEY, { transcript: path, reply: "", now: T0 + 60_000, budget: 1000 }).map((r) => r.rid)).toEqual(["r-old00000"]);
    } finally {
      spy.mockRestore();
    }
    expect(lines.join("")).toContain("1 older report(s) not checked");
    expect(open(path)).toEqual([]); // the default budget covers it
  });

  test("[unverified r-…] in the reply or a manager message clears it as labelled-unverified", () => {
    rec();
    expect(open(null, "Done, but [unverified r-aaaa1111] for the migration.")).toEqual([]);
    expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("labelled-unverified");
    rec({ rid: "r-bbbb2222", agentId: "bbbb2222cc" });
    expect(open(mgr([{ text: "Owner: [unverified r-bbbb2222]" }]))).toEqual([]);
  });

  test("a stop beat with no record becomes an unchecked record that needs verification (critic item 21)", () => {
    rec({ need: "none" });
    writeBeat(KEY, "cccc3333dd", { v: 1, ts: T0 + 1000, ev: "stop", type: "tester" });
    writeBeat(KEY, "eeee4444ff", { v: 1, ts: T0 - 1000, ev: "stop", type: "tester" }); // older than the first record: predates the hook
    const path = mgr([{ text: "launching" }]);
    writeTranscript(join(ctx.app, "mgr", "subagents", "agent-cccc3333dd.jsonl"), [{ brief: "x" }]);
    writeTranscript(join(ctx.app, "mgr", "subagents", "agent-eeee4444ff.jsonl"), [{ brief: "x" }]);
    expect(open(path)).toEqual(["r-cccc3333"]);
    expect(readRecord(KEY, "r-cccc3333")).toMatchObject({ role: "tester", need: "verify", risk: { reasons: ["unchecked"] } });
    expect(open(mgr([{ bash: "bun test", out: bunOut(2) }], true))).toEqual([]); // unchecked: nothing to match, any passing check counts
  });

  test("the manager's own check counts: tests over the worker's files, or its preflight / gh run / gh release view", () => {
    rec({ checks: [{ claim: { kind: "build", text: "build ok" }, verdict: "untraced" }] });
    expect(open(mgr([{ bash: "bun test", out: bunOut(3) }]))).toEqual(["r-aaaa1111"]); // a test run that says nothing of the worker's work
    expect(open(mgr([{ bash: "bun test", out: `${bunOut(3)}\nsrc/a.ts` }], true))).toEqual([]);
    expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("check");
    for (const [i, cmd] of ["bun scripts/preflight.ts", "gh run view 123 --exit-status", "gh release view v3.26.1"].entries()) {
      rec({ rid: `r-cccc000${i}`, agentId: `cccc000${i}x`, checks: [{ claim: { kind: "build", text: "build ok" }, verdict: "untraced" }] });
      expect(open(mgr([{ bash: cmd, out: "ok" }]))).toEqual([]);
      expect(readRecord(KEY, `r-cccc000${i}`)?.resolved?.how).toBe("check");
    }
    rec({ rid: "r-dddd0000", agentId: "dddd0000x" });
    expect(open(mgr([{ bash: "gh run view 9", out: "failed", exit: 1 }]))).toEqual(["r-dddd0000"]); // a failing check clears nothing
  });

  test("regression r-a27a4dc5: a stop beat with no worker transcript (an internal agent typed as the main agent) is never unchecked", () => {
    rec({ need: "none" });
    writeBeat(KEY, "a27a4dc5301e62afe", { v: 1, ts: T0 + 1000, ev: "stop", type: "manager" });
    expect(open(mgr([{ text: "launching" }]))).toEqual([]);
    expect(open(null)).toEqual([]); // no manager transcript: no way to tell a worker, so nothing is created
    expect(readRecord(KEY, "r-a27a4dc5")).toBeNull();
  });
});

describe("stop gate", () => {
  const gate = (reply: string, inFlight = "") => stopGate(KEY, { transcript: null, reply, inFlight, now: T0 + 60_000 });

  test("no completion claim in the reply: the need carries forward silently", () => {
    rec();
    expect(gate("Waiting for the reviewer.")).toEqual({ block: null, notify: [] });
    expect(readRecord(KEY, "r-aaaa1111")?.blocks).toBe(0);
    expect(COMPLETION_RE.test("Semua sudah beres")).toBe(true);
    for (const t of ["Saya sudah membaca brief", "passing along the brief to the tester", "nothing to report yet"]) expect(COMPLETION_RE.test(t)).toBe(false);
    for (const t of ["Tests passed.", "Merged and done", "Pekerjaan selesai", "semua lulus"]) expect(COMPLETION_RE.test(t)).toBe(true);
  });

  test("blocks twice, then marks the record owner-notified and lets the turn end", () => {
    rec();
    const first = gate("All done.");
    expect(first.block).toContain("r-aaaa1111 (risk high: data)");
    expect(first.block!.length).toBeLessThanOrEqual(GATE_REASON_MAX);
    expect(gate("Done.").block).not.toBeNull();
    const third = gate("Done.");
    expect(third.block).toBeNull();
    expect(third.notify.map((r) => r.rid)).toEqual(["r-aaaa1111"]);
    expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("owner-notified");
    expect(gate("Done.")).toEqual({ block: null, notify: [] });
  });

  test("a running worker whose brief cites the rid (a review in flight) holds the block", () => {
    rec();
    expect(gate("Selesai.", "Review report r-aaaa1111: read the diff").block).toBeNull();
    expect(gate("Selesai.", "").block).not.toBeNull();
  });

  test("the reason stays within the cap with many open records", () => {
    for (let i = 0; i < 20; i++) rec({ rid: `r-${String(i).padStart(8, "0")}`, agentId: `${String(i).padStart(8, "0")}x` });
    expect(gate("done").block!.length).toBeLessThanOrEqual(GATE_REASON_MAX);
    expect(listRecords(KEY).every((r) => r.blocks === 1)).toBe(true);
  });
});

describe("done gate", () => {
  test("doneRefusal reads the manager transcript the SubagentStop hook remembered", () => {
    rec();
    expect(doneRefusal(KEY, "finished")).toStartWith("Not reported: Unverified worker reports: r-aaaa1111");
    writeManagerMeta(KEY, mgr([{ bash: "git diff", out: diffOut }]));
    expect(doneRefusal(KEY, "finished")).toBeNull();
    expect(doneRefusal("no-such-manager", "finished")).toBeNull();
  });

  test("node_report kind=done is refused while a need is open; other kinds and a cited [unverified] pass", async () => {
    writeRole("noc-1");
    rec();
    const [tool] = nodeTools({ managerId: KEY, call: async () => ({}), loadConfig: async () => ({}) as never, project: "/w" });
    const refused = await tool!.handler({ kind: "done", title: "migration shipped" });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("r-aaaa1111");
    expect((await tool!.handler({ kind: "progress", title: "half way" })).isError).not.toBe(true);
    expect((await tool!.handler({ kind: "done", title: "shipped", body: "[unverified r-aaaa1111] owner asked to skip" })).isError).not.toBe(true);
  });
});
