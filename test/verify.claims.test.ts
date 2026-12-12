import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrace } from "../src/supervise/worker.trace.ts";
import { extractClaims, parseStatus } from "../src/verify/verify.claims.ts";
import { checkClaims, filesOf } from "../src/verify/verify.match.ts";
import { bunOut, type Step, writeTranscript } from "./verify.fixture.ts";

const kinds = (report: string) => extractClaims(report).map((c) => c.kind);

describe("claims", () => {
  test("STATUS line, or null when missing", () => {
    expect(parseStatus("intro\nSTATUS: PARTIAL: half done")).toBe("PARTIAL");
    expect(parseStatus("status done")).toBeNull();
  });

  test("tests, build, typecheck and lint claims; one per kind", () => {
    expect(kinds("STATUS: PARTIAL\nAll tests pass. tsc is clean, lint ok, build succeeded.")).toEqual(["tests", "typecheck", "lint", "build"]);
    expect(kinds("STATUS: PARTIAL\n12 pass, 0 fail")).toEqual(["tests"]);
    expect(kinds("STATUS: PARTIAL\nI wrote the tests. Typecheck still red.")).toEqual([]);
  });

  test("fixed counts only with STATUS DONE; commits keep their hash", () => {
    expect(kinds("STATUS: PARTIAL\nfixed the parser")).toEqual([]);
    expect(kinds("STATUS: DONE\nfixed the parser")).toEqual(["fixed"]);
    expect(extractClaims("STATUS: PARTIAL\nCommitted as 1a2b3c4d on the branch").map((c) => c.ref)).toEqual(["1a2b3c4d"]);
  });
});

describe("claims vs the transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "cm-verify-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const check = (report: string, steps: Step[], commitExists = (_: string) => true) => {
    const path = writeTranscript(join(dir, `t${Math.random()}.jsonl`), steps);
    return checkClaims(extractClaims(report), readTrace(path).events, commitExists);
  };
  const verdicts = (report: string, steps: Step[]) => check(report, steps).map((c) => c.verdict);

  test("a passing test run after the last edit verifies; a failing one contradicts", () => {
    expect(verdicts("STATUS: DONE\ntests pass", [{ edit: "/p/a.ts" }, { bash: "cd /p && bun test", out: bunOut(5) }])).toEqual(["verified"]);
    const bad = check("STATUS: DONE\ntests pass", [{ edit: "/p/a.ts" }, { bash: "bun test", out: bunOut(4, 1), exit: 1 }]);
    expect(bad[0]).toMatchObject({ verdict: "contradicted", why: "last tests run: 1 failed" });
  });

  test("no test run, or none after the last edit, is untraced", () => {
    expect(check("STATUS: DONE\ntests pass", [{ edit: "/p/a.ts" }])[0]).toMatchObject({ verdict: "untraced", why: "no tests run" });
    const stale = check("STATUS: DONE\ntests pass", [{ bash: "bun test", out: bunOut(5) }, { edit: "/p/a.ts" }]);
    expect(stale[0]).toMatchObject({ verdict: "untraced", why: "no tests run after last edit" });
  });

  test("a cut summary falls back to the exit code; a typecheck claim needs a typecheck run", () => {
    expect(verdicts("STATUS: DONE\ntests pass", [{ bash: "bun test 2>&1 | tail -3", out: "Ran 5 tests" }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bun test", out: bunOut(5) }])).toEqual(["untraced"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bun run typecheck", out: "$ tsc --noEmit" }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bunx tsc --noEmit", out: "error TS2305", exit: 2 }])).toEqual(["contradicted"]);
  });

  test("fixed needs an edit and a passing check after it", () => {
    expect(verdicts("STATUS: DONE\nfixed it", [{ edit: "/p/a.ts" }, { bash: "bun test", out: bunOut(3) }])).toEqual(["verified"]);
    expect(check("STATUS: DONE\nfixed it", [{ bash: "bun test", out: bunOut(3) }])[0]).toMatchObject({ verdict: "untraced", why: "no edit" });
    expect(verdicts("STATUS: DONE\nfixed it", [{ edit: "/p/a.ts" }])).toEqual(["untraced"]);
  });

  test("a commit is verified only when its hash is in the transcript and in the repo", () => {
    const steps: Step[] = [{ bash: "git commit -m x", out: "[main 1a2b3c4d] x" }];
    expect(check("STATUS: DONE\ncommitted 1a2b3c4d", steps)[0]!.verdict).toBe("verified");
    expect(check("STATUS: DONE\ncommitted 1a2b3c4d", steps, () => false)[0]).toMatchObject({ verdict: "untraced", why: "commit not in repo" });
    expect(check("STATUS: DONE\ncommitted 9f9f9f9f", steps)[0]).toMatchObject({ verdict: "untraced", why: "hash not in transcript" });
  });

  test("the S0 fixture parses: no claims, no edits", () => {
    const events = readTrace(join(import.meta.dir, "fixtures/verify/subagent-bash.jsonl")).events;
    expect(filesOf(events)).toEqual([]);
    expect(checkClaims(extractClaims("STATUS: DONE\n1. `echo hello`"), events, () => true)).toEqual([]);
  });
});
