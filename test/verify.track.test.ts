import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildRecord, REVIEW_ROLES } from "../src/commands/hook.verify.ts";
import { escalationResult } from "../src/commands/hook.escalate.ts";
import { failedCheckOf, openRecords } from "../src/verify/verify.gate.ts";
import { escalation } from "../src/verify/verify.escalate.ts";
import { appendTrack, noteOutcome, noteReport, noteReverts, readTrack, spotRate, trackLevel, trackPath } from "../src/verify/verify.track.ts";
import { spotCheck } from "../src/verify/verify.risk.ts";
import { writeRecord } from "../src/verify/verify.store.ts";
import type { ReportRecord, TrackLine } from "../src/verify/verify.types.ts";
import { traceEvents } from "../src/verify/verify.gate.ts";
import { useTempHome } from "./test.home.ts";
import { bunOut, writeTranscript } from "./verify.fixture.ts";

const ctx = useTempHome();
const KEY = "m1";
// Real clock, not a fixed date: the hook runs escalation() with Date.now() (and in a subprocess), so fixtures older than SAME_TASK_MS (24h) would fall out of the window.
const NOW = Date.now();
const SONNET = "claude-sonnet-5-5";

function rec(o: Partial<ReportRecord> = {}): ReportRecord {
  return {
    v: 1, rid: "r-aaaa1111", key: KEY, agentId: "aaaa1111bb", role: "coder", model: SONNET, cwd: "/w", at: new Date(NOW).toISOString(),
    status: "DONE", briefHash: "0", files: ["/w/src/a.ts"], commits: [], risk: { level: "low", reasons: [] }, brief: "fix the parser bug in src/a.ts",
    checks: [{ claim: { kind: "tests", text: "tests pass" }, verdict: "verified" }], shape: { chars: 100, reshaped: false },
    need: "none", spot: false, blocks: 0, mgrOffset: 0, label: "", ...o,
  };
}
const line = (rid: string, outcome: TrackLine["outcome"], o: Partial<TrackLine> = {}): TrackLine => ({
  at: new Date(NOW).toISOString(), role: "coder", model: SONNET, rid, briefHash: "0", outcome, source: "claims", ...o,
});
const seed = (ok: number, wrong: number) => {
  for (let i = 0; i < ok + wrong; i++) appendTrack(line(`r-${String(i).padStart(8, "0")}`, i < wrong ? "wrong" : "ok"));
};
const sources = (rid: string) => readTrack().filter((t) => t.rid === rid).map((t) => `${t.source}:${t.outcome}`);

describe("outcome sources", () => {
  test("contradicted claims are wrong, verified ones ok, no STATUS is format", () => {
    noteReport(rec({ rid: "r-00000001" }), "", REVIEW_ROLES);
    noteReport(rec({ rid: "r-00000002", checks: [{ claim: { kind: "tests", text: "tests pass" }, verdict: "contradicted" }] }), "", REVIEW_ROLES);
    noteReport(rec({ rid: "r-00000003", status: null }), "", REVIEW_ROLES);
    expect(sources("r-00000001")).toEqual(["claims:ok"]);
    expect(sources("r-00000002")).toEqual(["claims:wrong"]);
    expect(sources("r-00000003")).toEqual(["claims:format"]);
  });

  test("FAILED and BLOCKED add a status failure that accuracy ignores", () => {
    noteReport(rec({ rid: "r-00000004", status: "FAILED" }), "", REVIEW_ROLES);
    noteReport(rec({ rid: "r-00000005", status: "BLOCKED" }), "", REVIEW_ROLES);
    expect(sources("r-00000004")).toEqual(["claims:ok", "status:wrong"]);
    expect(sources("r-00000005")).toEqual(["claims:ok", "status:wrong"]);
    expect(trackLevel("coder", SONNET).n).toBe(2);
  });

  test("a failing review citing the rid marks that report wrong; a passing one does not", () => {
    writeRecord(rec({ rid: "r-cccc3333" }));
    writeRecord(rec({ rid: "r-dddd4444" }));
    noteReport(rec({ rid: "r-eeee5555", role: "reviewer", status: "DONE" }), "review r-cccc3333", REVIEW_ROLES);
    noteReport(rec({ rid: "r-ffff6666", role: "reviewer", status: "FAILED" }), "review r-dddd4444 and r-ffff6666", REVIEW_ROLES);
    expect(sources("r-cccc3333")).toEqual([]);
    expect(sources("r-dddd4444")).toEqual(["review:wrong"]);
    expect(sources("r-ffff6666")).toEqual(["claims:ok", "status:wrong"]);
  });

  test("a failing manager check of a claimed class marks the report wrong, once", () => {
    const r = rec({ need: "verify", risk: { level: "high", reasons: ["data"] } });
    writeRecord(r);
    const path = writeTranscript(join(ctx.app, "mgr.jsonl"), [{ bash: "bun test", out: bunOut(2, 1), exit: 1 }]);
    expect(failedCheckOf(r, traceEvents(path, 0))).toBe(true);
    expect(failedCheckOf(rec({ checks: [{ claim: { kind: "build", text: "build ok" }, verdict: "verified" }] }), traceEvents(path, 0))).toBe(false);
    openRecords(KEY, { transcript: path, reply: "", now: NOW });
    openRecords(KEY, { transcript: path, reply: "", now: NOW });
    expect(sources("r-aaaa1111")).toEqual(["check:wrong"]);
  });

  test("a revert commit in the worker's repository marks the report wrong, once", () => {
    const repo = join(ctx.home, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => {
      const p = Bun.spawnSync(["git", "-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { stdout: "pipe", stderr: "pipe" });
      expect(p.exitCode).toBe(0);
      return p.stdout.toString().trim();
    };
    git("init", "-q");
    writeFileSync(join(repo, "a.txt"), "1");
    git("add", ".");
    git("commit", "-qm", "init");
    writeFileSync(join(repo, "a.txt"), "2");
    git("commit", "-qam", "change");
    const hash = git("rev-parse", "HEAD");
    const r = rec({ cwd: repo, commits: [hash.slice(0, 8)] });
    expect(noteReverts([r], NOW)).toBe(0);
    git("revert", "--no-edit", "HEAD");
    expect(noteReverts([r], NOW)).toBe(1);
    expect(noteReverts([r], NOW)).toBe(0);
    expect(sources("r-aaaa1111")).toEqual(["revert:wrong"]);
  });
});

describe("level", () => {
  test("fewer than 10 samples is new: base rate, no accuracy", () => {
    seed(0, 9);
    expect(trackLevel("coder", SONNET)).toEqual({ level: "new", acc: null, n: 9 });
    expect(spotRate("new", SONNET)).toBe(10);
  });

  test("thresholds: >=0.9 base, 0.75-0.9 doubled (at least 30), below 0.75 all", () => {
    seed(9, 1);
    expect(trackLevel("coder", SONNET).level).toBe("high");
    expect(spotRate("high", "claude-opus-5-5")).toBe(5);
    appendTrack(line("r-11111111", "wrong")); // 9/11 = 0.82
    expect(trackLevel("coder", SONNET).level).toBe("mid");
    expect(spotRate("mid", "claude-opus-5-5")).toBe(30);
    expect(spotRate("mid", "claude-haiku-5")).toBe(40);
    for (const rid of ["r-22222222", "r-33333333", "r-44444444"]) appendTrack(line(rid, "wrong")); // 9/14 = 0.64
    const low = trackLevel("coder", SONNET);
    expect(low.level).toBe("low");
    expect(spotRate("low", SONNET)).toBe(100);
    expect(spotCheck("r-anything", SONNET, 100)).toBe(true);
  });

  test("only the last 50 reports of the same role and model count", () => {
    seed(0, 20);
    for (let i = 0; i < 50; i++) appendTrack(line(`r-ok${String(i).padStart(5, "0")}`, "ok"));
    appendTrack(line("r-other001", "wrong", { role: "reviewer" }));
    expect(trackLevel("coder", SONNET)).toEqual({ level: "high", acc: 1, n: 50 });
    expect(trackLevel("reviewer", SONNET).n).toBe(1);
  });

  test("the label shows the level and a low level verifies every low-risk report", () => {
    const build = () => buildRecord({ key: KEY, agentId: "aaaa1111bb", role: "coder", cwd: "/w", report: "STATUS: DONE\nall good", events: [{ kind: "usage", model: SONNET } as never], mgrOffset: 0, overflow: "", reshaped: false, now: new Date(NOW) }, () => true);
    expect(build().label).toContain("track new");
    expect(build().spot).toBe(false);
    seed(5, 5);
    const r = build();
    expect(r.label).toContain("track 50%/10");
    expect(r.spot).toBe(true);
    expect(r.need).toBe("verify");
  });

  test("the track file is 0600", () => {
    seed(1, 0);
    expect(statSync(trackPath()).mode & 0o777).toBe(0o600);
  });
});

describe("escalation", () => {
  const failTwice = () => {
    for (const rid of ["r-aaaa0001", "r-aaaa0002"]) noteOutcome(rec({ rid }), "wrong", "claims", new Date(NOW).toISOString());
  };
  const launch = (o: Record<string, unknown> = {}) => ({ prompt: "fix the parser bug in src/a.ts please", model: "sonnet", ...o });

  test("two failures of the same brief on sonnet deny a relaunch and name opus", () => {
    failTwice();
    const reason = escalation(KEY, launch(), NOW);
    expect(reason).toContain("opus");
    expect(reason).toContain("r-aaaa0001");
  });

  test("allows: opus, one failure, another manager, a different task, an old failure, an unknown model", () => {
    noteOutcome(rec({ rid: "r-aaaa0001" }), "wrong", "claims", new Date(NOW).toISOString());
    expect(escalation(KEY, launch(), NOW)).toBeNull();
    noteOutcome(rec({ rid: "r-aaaa0002" }), "wrong", "check", new Date(NOW).toISOString());
    expect(escalation(KEY, launch({ model: "opus" }), NOW)).toBeNull();
    expect(escalation(KEY, launch({ model: "inherit" }), NOW)).toBeNull();
    expect(escalation("m2", launch(), NOW)).toBeNull();
    expect(escalation(KEY, launch({ prompt: "write the release notes for the website" }), NOW)).toBeNull();
    expect(escalation(KEY, launch(), NOW + 25 * 3600_000)).toBeNull();
    expect(escalation(KEY, launch(), NOW)).not.toBeNull();
  });

  test("a launch with no model is judged by the model that failed; same task also by an edited file named in the brief", () => {
    failTwice();
    expect(escalation(KEY, { prompt: "fix the parser bug in src/a.ts" }, NOW)).toContain("sonnet");
    expect(escalation(KEY, { prompt: "totally reworded: look again at src/a.ts" }, NOW)).toBeNull(); // one file alone is not the same task
    expect(escalation(KEY, { prompt: "fix the parser in src/a.ts, then check the other thing" }, NOW)).not.toBeNull(); // one file plus brief overlap
    for (const rid of ["r-bbbb0001", "r-bbbb0002"]) noteOutcome(rec({ rid, key: "m3", files: ["/w/src/a.ts", "/w/src/b.ts"], brief: "something else" }), "wrong", "claims", new Date(NOW).toISOString());
    expect(escalation("m3", { prompt: "please redo a.ts and src/b.ts from scratch", model: "haiku" }, NOW)).toContain("haiku"); // two files named
  });

  test("no false positives: a longer basename, generic names, an opus failure, only one failing rid", () => {
    const fail = (key: string, rid: string, o: Partial<ReportRecord>) => noteOutcome(rec({ rid, key, ...o }), "wrong", "claims", new Date(NOW).toISOString());
    for (const rid of ["r-cccc0001", "r-cccc0002"]) fail("m4", rid, { files: ["/w/src/a.ts", "/w/src/index.ts", "/w/package.json"], brief: "alpha beta" });
    expect(escalation("m4", { prompt: "update data.ts and metadata.ts, see also index.ts and package.json", model: "sonnet" }, NOW)).toBeNull();
    expect(escalation("m4", { prompt: "touch index.ts and package.json and README.md", model: "sonnet" }, NOW)).toBeNull();
    for (const rid of ["r-dddd0001", "r-dddd0002"]) fail("m5", rid, { model: "claude-opus-5-5" });
    expect(escalation("m5", { prompt: "fix the parser bug in src/a.ts please", model: "sonnet" }, NOW)).toBeNull();
    fail("m6", "r-eeee0001", {});
    fail("m6", "r-eeee0002", { model: "claude-opus-5-5" });
    expect(escalation("m6", { prompt: "fix the parser bug in src/a.ts please", model: "sonnet" }, NOW)).toBeNull();
  });

  test("pieces of code saved as files do not make another brief the same task; a real pair still does", () => {
    const junk = [",", ")", "\\n", "5", ":", '","', "a)", "  "];
    const fail = (key: string, files: string[]) => {
      for (const rid of [`r-${key}-1`, `r-${key}-2`]) noteOutcome(rec({ rid, key, files, brief: "alpha beta" }), "wrong", "claims", new Date(NOW).toISOString());
    };
    fail("m7", junk);
    const other = { prompt: 'write the notes (short), then print ",", a), 5: and "\\n"  ', model: "sonnet" };
    expect(escalation("m7", other, NOW)).toBeNull();
    fail("m8", [...junk, "/w/src/a.ts", "/w/src/my file.ts"]);
    expect(escalation("m8", other, NOW)).toBeNull();
    expect(escalation("m8", { prompt: "redo a.ts and src/my file.ts", model: "sonnet" }, NOW)).toContain("r-m8-2");
  });

  test("a track line keeps at most 20 files", () => {
    noteOutcome(rec({ rid: "r-ffff0001", files: Array.from({ length: 30 }, (_, i) => `/w/f${i}.ts`) }), "ok", "claims");
    expect(readTrack().find((t) => t.rid === "r-ffff0001")?.files).toHaveLength(20);
  });

  test("escalationResult denies a manager's Agent call only", () => {
    failTwice();
    const input = { session_id: KEY, tool_name: "Agent", tool_input: launch() };
    expect(escalationResult(input, {})?.decision).toBe("deny");
    expect(escalationResult({ ...input, agent_id: "w1" }, {})).toBeNull();
    expect(escalationResult({ ...input, tool_name: "Bash" }, {})).toBeNull();
  });

  const run = async (input: object) => {
    const proc = Bun.spawn([process.execPath, resolve(import.meta.dir, "..", "src", "cli.ts"), "hook", "pre-tool-use"], { env: { ...process.env }, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { out, code };
  };

  test("the hook prints the deny, and fails open on an unreadable track file", async () => {
    failTwice();
    const input = { session_id: KEY, cwd: ctx.home, tool_name: "Agent", tool_input: launch() };
    const denied = await run(input);
    expect(JSON.parse(denied.out).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(JSON.parse(denied.out).hookSpecificOutput.permissionDecisionReason).toContain("opus");
    rmSync(trackPath());
    mkdirSync(trackPath()); // unreadable as a file: the check throws and the call is left alone
    const open = await run(input);
    expect(open.code).toBe(0);
    expect(open.out).not.toContain("deny");
  }, 30_000);
});
