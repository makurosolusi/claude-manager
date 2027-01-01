import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { nodeTools } from "../src/nodes/nodes.mcp.ts";
import { writeBeat } from "../src/policy/heartbeat.ts";
import * as trace from "../src/supervise/worker.trace.ts";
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

  describe("a report further back than the budget is checked against the end of the file", () => {
    const BUDGET = 3000;
    const filler: Step = { text: "x".repeat(5000) };
    const run = (reply = "") => {
      const lines: string[] = [];
      const spy = spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => (lines.push(String(s)), true));
      try {
        const left = openRecords(KEY, { transcript: join(ctx.app, "mgr.jsonl"), reply, now: T0 + 60_000, budget: BUDGET }).map((r) => r.rid);
        return { left, err: lines.join("") };
      } finally {
        spy.mockRestore();
      }
    };
    const testRun: Step = { bash: "bun test src/a.test.ts", out: bunOut(3) };

    test("a matching test run there clears it; the half line the end begins in is ignored", () => {
      rec();
      mgr([filler, testRun]);
      expect(run()).toEqual({ left: [], err: "" });
      expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("check");
    });

    test.each([
      ["a check only in the unread middle", [testRun, filler]],
      ["nothing relevant at the end", [filler, { bash: "ls", out: "a" }]],
    ] as [string, Step[]][])("%s: stays open, one stderr line", (_name, steps) => {
      rec();
      mgr(steps);
      const { left, err } = run();
      expect(left).toEqual(["r-aaaa1111"]);
      expect(err.match(/1 older report\(s\) not checked/g)).toHaveLength(1);
    });

    test("[unverified r-…] at the end or in the reply clears it", () => {
      rec();
      rec({ rid: "r-bbbb2222", agentId: "bbbb2222cc" });
      mgr([filler, { text: "[unverified r-aaaa1111]" }]);
      expect(run("[unverified r-bbbb2222]")).toEqual({ left: [], err: "" });
      expect(readRecord(KEY, "r-aaaa1111")?.resolved?.how).toBe("labelled-unverified");
    });

    test("three reports far back: the end is read once and all are judged", () => {
      for (const n of [0, 1, 2]) rec({ rid: `r-0000000${n}`, agentId: `0000000${n}x`, mgrOffset: n });
      const path = mgr([filler, testRun]);
      const spy = spyOn(trace, "readTrace");
      try {
        expect(run().left).toEqual([]);
        expect(spy.mock.calls.filter((c) => c[1] === Bun.file(path).size - BUDGET)).toHaveLength(1);
        expect(spy.mock.calls.every((c) => c[1]! >= Bun.file(path).size - BUDGET)).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    test("with the budget spent, a check before a report never clears it", () => {
      mgr([filler, testRun]);
      const between = Bun.file(join(ctx.app, "mgr.jsonl")).size;
      mgr([{ text: "y".repeat(1500) }], true);
      const newer = Bun.file(join(ctx.app, "mgr.jsonl")).size;
      mgr([{ text: "z".repeat(800) }], true);
      rec({ rid: "r-0000000a", agentId: "0000000ax", mgrOffset: newer });
      rec({ mgrOffset: between }); // its own span fits the budget, but not what is left after the newer one
      expect(run().left.sort()).toEqual(["r-0000000a", "r-aaaa1111"]);
    });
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
    rec({ rid: "r-dddd0000", agentId: "dddd0000x", role: "releaser" });
    expect(open(mgr([{ bash: "gh run view 9", out: "failed", exit: 1 }]))).toContain("r-dddd0000"); // a failing check clears nothing
  });

  const resolvedBy = (rid: string, cmd: string) => {
    open(mgr([{ bash: cmd, out: "ok" }]));
    return readRecord(KEY, rid)?.resolved?.how;
  };
  const NOT_CI = [{ claim: { kind: "build" as const, text: "build ok" }, verdict: "untraced" as const }];

  test("gh run view/watch and gh release view clear only a releaser's report or one with CI/release claims", () => {
    rec({ rid: "r-cc000001", agentId: "cc000001x", role: "releaser", checks: NOT_CI });
    rec({ rid: "r-cc000002", agentId: "cc000002x", role: "coder", checks: [{ claim: { kind: "fixed", text: "release workflow fixed" }, verdict: "untraced" }] });
    rec({ rid: "r-cc000003", agentId: "cc000003x", role: "coder", checks: NOT_CI });
    for (const cmd of ["gh run view 123 --exit-status", "gh run watch 123", "gh release view v3.26.1"]) {
      expect(resolvedBy("r-cc000001", cmd)).toBe("check");
      rec({ rid: "r-cc000001", agentId: "cc000001x", role: "releaser", checks: NOT_CI }); // reopen for the next command
    }
    expect(resolvedBy("r-cc000002", "gh run view 123")).toBe("check");
    expect(readRecord(KEY, "r-cc000003")?.resolved).toBeUndefined(); // an unrelated coder report stays open
  });

  test("gh run list never clears a report, even a releaser's", () => {
    rec({ rid: "r-cc000004", agentId: "cc000004x", role: "releaser", checks: [{ claim: { kind: "fixed", text: "CI release green" }, verdict: "untraced" }] });
    expect(resolvedBy("r-cc000004", "gh run list --limit 5")).toBeUndefined();
  });

  test("a preflight clears only a report whose commit is in the HEAD of its checkout", () => {
    const repo = join(ctx.app, "repo");
    const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdout: "pipe" });
    Bun.spawnSync(["git", "init", "-q", repo]);
    git("commit", "--allow-empty", "-qm", "one");
    const inHead = git("rev-parse", "HEAD").stdout.toString().trim();
    rec({ rid: "r-cc000005", agentId: "cc000005x", cwd: repo, commits: [inHead], checks: NOT_CI });
    rec({ rid: "r-cc000006", agentId: "cc000006x", cwd: repo, commits: ["0123456789abcdef0123456789abcdef01234567"], checks: NOT_CI }); // not in HEAD
    rec({ rid: "r-cc000007", agentId: "cc000007x", cwd: repo, commits: [], checks: NOT_CI });
    open(mgr([{ bash: "bun scripts/preflight.ts", out: "ok" }]));
    expect(readRecord(KEY, "r-cc000005")?.resolved?.how).toBe("check");
    expect(readRecord(KEY, "r-cc000006")?.resolved).toBeUndefined();
    expect(readRecord(KEY, "r-cc000007")?.resolved).toBeUndefined();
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
