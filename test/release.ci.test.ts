import { describe, expect, test } from "bun:test";
import { readCiFailures, ciReport, pickRun } from "../scripts/release.ci";
import { failedTestNames } from "../scripts/release.lib";

// Saved shape of `gh api repos/{owner}/{repo}/actions/jobs/<id>/logs`: `<timestamp> <line>`, a BOM first, no job or step columns.
const at = (line: string) => `2026-12-22T17:52:30.0205186Z ${line}`;
const jobLog = (...fails: string[]) => "﻿" + [
  at("bun test v1.4.5"),
  ...Array.from({ length: 20_000 }, (_, i) => at(`(pass) filler ${i} [0.1ms]`)), // far past where `--log-failed` cuts
  ...fails.map((n) => at(`(fail) ${n} [12.34ms]`)),
  at("##[error]Process completed with exit code 1."),
].join("\r\n");

const jobs = [
  { databaseId: 1, name: "check (1)", conclusion: "failure" },
  { databaseId: 2, name: "check (2)", conclusion: "success" },
  { databaseId: 3, name: "check (3)", conclusion: "failure" },
  { databaseId: 4, name: "windows", conclusion: "skipped" },
];

/** A `gh` that answers from saved samples; a missing log fails as the real one does. */
function fakeGh(logs: Record<number, string>, list = jobs) {
  const calls: string[] = [];
  const gh = async (args: string[]) => {
    calls.push(args.join(" "));
    if (args[0] === "run") return JSON.stringify({ jobs: list });
    const id = Number(/jobs\/(\d+)\/logs$/.exec(args[1]!)![1]);
    if (logs[id] === undefined) throw new Error("`gh api` exited 1: HTTP 404");
    return logs[id]!;
  };
  return { gh, calls };
}

describe("the run a dispatch started", () => {
  const sha = "a".repeat(40);
  const old = { databaseId: 1, headSha: sha };

  test("is the one of this commit that was not listed before", () => {
    expect(pickRun([old, { databaseId: 3, headSha: "b".repeat(40) }, { databaseId: 2, headSha: sha }], sha, ["1"])).toBe("2");
  });

  test("is null while only an older run or none is listed", () => {
    expect(pickRun([old], sha, ["1"])).toBeNull();
    expect(pickRun([], sha, [])).toBeNull();
  });

  test("with nothing known is the first of this commit", () => {
    expect(pickRun([old], sha, [])).toBe("1");
  });
});

describe("CI failures from whole job logs", () => {
  test("a line of the job log API counts, with its timestamp and BOM", () => {
    expect(failedTestNames(`﻿${at("(fail) math > adds [6.84ms]")}\r\n`)).toEqual(["math > adds"]);
  });

  test("lists every failure past the cut, of every failed job, and reads only the failed jobs", async () => {
    const { gh, calls } = fakeGh({ 1: jobLog("first > a", "first > b"), 3: jobLog("third > c") });
    const found = await readCiFailures("77", gh);
    expect(found).toEqual({ names: ["first > a", "first > b", "third > c"], unnamed: [] });
    expect(calls).toEqual([
      "run view 77 --json jobs",
      "api repos/{owner}/{repo}/actions/jobs/1/logs",
      "api repos/{owner}/{repo}/actions/jobs/3/logs",
    ]);
    expect(ciReport(found)).toBe("  (fail) first > a\n  (fail) first > b\n  (fail) third > c");
  });

  test("a log that can't be read is an error naming the job and run", async () => {
    const { gh } = fakeGh({ 1: jobLog("first > a") });
    await expect(readCiFailures("77", gh)).rejects.toThrow('cannot read the log of job "check (3)" (3) of run 77: `gh api` exited 1: HTTP 404');
    await expect(readCiFailures("77", fakeGh({ 1: jobLog("first > a"), 3: " \n" }).gh)).rejects.toThrow("the log is empty");
  });

  test("a failed job without a test name is reported, never dropped", async () => {
    const { gh } = fakeGh({ 1: jobLog("hook perf p95"), 3: at("##[error]src/a.ts: type error") });
    const found = await readCiFailures("77", gh);
    expect(found.unnamed).toEqual(["check (3) (failure)"]);
    expect(ciReport(found)).toContain("job check (3) (failure): no failed test name in its log");
  });

  test("a run with no failed job says what the jobs concluded", async () => {
    const found = await readCiFailures("77", fakeGh({}, [{ databaseId: 4, name: "check (1)", conclusion: "skipped" }]).gh);
    expect(found).toEqual({ names: [], unnamed: [] });
    await expect(readCiFailures("77", fakeGh({}, []).gh)).resolves.toEqual({ names: [], unnamed: [] });
    expect(ciReport(found)).toBe("  (no job of this run reports a failure; check that check (1) ran)");
  });
});
