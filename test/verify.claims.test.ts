import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrace } from "../src/supervise/worker.trace.ts";
import { extractClaims, parseStatus } from "../src/verify/verify.claims.ts";
import { bashWrites, checkClaims, filesOf } from "../src/verify/verify.match.ts";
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

  test("a negation or a failure count near a tests claim is no claim", () => {
    expect(kinds("STATUS: PARTIAL\nThe tests did not pass yet.")).toEqual([]);
    expect(kinds("STATUS: PARTIAL\ntests: 12 pass, 3 fail")).toEqual([]);
    expect(kinds("STATUS: PARTIAL\nSebagian tests belum pass, and the specs didn't pass")).toEqual([]);
    expect(kinds("STATUS: DONE\nThe old suite did not run. Later: all tests pass.")).toEqual(["tests"]);
    expect(extractClaims("STATUS: DONE\nAll 12 tests pass")[0]).toMatchObject({ kind: "tests", ref: "12" });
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
    expect(verdicts("STATUS: DONE\ntests pass", [{ bash: "bun test 2>&1", out: "Ran 5 tests" }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bun test", out: bunOut(5) }])).toEqual(["untraced"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bun run typecheck", out: "$ tsc --noEmit" }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntypecheck clean", [{ bash: "bunx tsc --noEmit", out: "error TS2305", exit: 2 }])).toEqual(["contradicted"]);
  });

  test("a pipe, || or ; masks the exit code: with no parsed summary the run is untraced, with one the summary decides", () => {
    const piped = check("STATUS: DONE\ntests pass", [{ bash: "bun test 2>&1 | tail -3", out: "Ran 5 tests" }]);
    expect(piped[0]).toMatchObject({ verdict: "untraced", why: "exit code masked by a pipe, || or ;" });
    expect(verdicts("STATUS: DONE\nlint clean", [{ bash: "bun run lint || true", out: "" }])).toEqual(["untraced"]);
    expect(verdicts("STATUS: DONE\nbuild ok", [{ bash: "bun run build; echo done", out: "done" }])).toEqual(["untraced"]);
    expect(verdicts("STATUS: DONE\ntests pass", [{ bash: "bun test | tail -5", out: bunOut(5) }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntests pass", [{ bash: "bun test | tail -5", out: bunOut(4, 1) }])).toEqual(["contradicted"]);
  });

  test("a targeted run of the changed files is enough test evidence, no full suite needed", () => {
    expect(verdicts("STATUS: DONE\ntests pass", [{ edit: "/p/a.ts" }, { bash: "bun test test/a.test.ts", out: bunOut(3) }])).toEqual(["verified"]);
    expect(verdicts("STATUS: DONE\ntests pass", [{ edit: "/p/a.ts" }, { bash: "claude-manager test --changed", out: bunOut(3) }])).toEqual(["verified"]);
  });

  test("a claimed test count that differs from the run's passes is untraced", () => {
    expect(check("STATUS: DONE\nAll 12 tests pass", [{ bash: "bun test", out: bunOut(9) }])[0]).toMatchObject({ verdict: "untraced", why: "claimed 12 passing, ran 9" });
    expect(verdicts("STATUS: DONE\nAll 9 tests pass", [{ bash: "bun test", out: bunOut(9) }])).toEqual(["verified"]);
  });

  test("Bash writes (redirect, tee, sed -i) count as edits; scratch paths and fd redirects do not", () => {
    const stale = check("STATUS: DONE\ntests pass", [{ bash: "bun test", out: bunOut(5) }, { bash: "sed -i '' 's/a/b/' src/a.ts", out: "" }]);
    expect(stale[0]).toMatchObject({ verdict: "untraced", why: "no tests run after last edit" });
    const path = writeTranscript(join(dir, "w.jsonl"), [
      { bash: "echo x > src/b.ts && cat a | tee -a notes.md", out: "" },
      { bash: "bun test > /tmp/out.txt 2>&1; ls 2>/dev/null", out: "" },
      { bash: "node -e 'x => y'", out: "" },
    ]);
    expect(filesOf(readTrace(path).events)).toEqual(["src/b.ts", "notes.md"]);
  });

  test.each<[string, string[]]>([
    // `>` as text or code
    ["bun -e 'const f = (a) => a > 5'", []],
    ["python3 - <<'EOF'\nif a > 3:\n  print(a > 3, \"x\")\nEOF", []],
    ['grep -n "=>" src/a.ts | head', []],
    ["awk '$1 > 4000' x.txt", []],
    ["[[ $a > b.ts ]] && (( n > 5 )) && echo $((n > 7)) # a > c.ts", []],
    // redirects
    ["echo x > src/b.ts && cat a | tee -a notes.md", ["src/b.ts", "notes.md"]],
    ["cat > \"src/my file.ts\" <<'EOF'\nconst a = (b) => b > 5, \"it's\"; // > z.ts\nEOF", ["src/my file.ts"]],
    ["cat <<'EOF' >> src/a.ts\nx > y\nEOF\necho z > src/after.ts", ["src/a.ts", "src/after.ts"]],
    ["bun test > /tmp/x.log 2>&1", []],
    ['echo x > "$TMPDIR/x.log"', []],
    ["cmd 2> err.log", ["err.log"]],
    ["cmd &> all.log", ["all.log"]],
    ["cmd > all.log 2> all.log", ["all.log"]],
    ["sh -c 'echo x > src/c.ts'", ["src/c.ts"]],
    ["(cd web && echo x > d.ts)", ["d.ts"]],
    ["bash <<'EOF'\necho x > src/e.ts\nEOF", ["src/e.ts"]],
    // tee and sed -i
    ["echo x | sudo tee a.conf b.conf > /dev/null", ["a.conf", "b.conf"]],
    ["sed -i '' 's/a>b/c/' src/a.ts", ["src/a.ts"]],
    ["sed -i.bak -e 's/a/b/' -e 's/c/d/' src/a.ts src/b.ts", ["src/a.ts", "src/b.ts"]],
    ["sed -i .bak 's/a/b/' src/a.ts", ["src/a.ts"]],
    ["sed -Ei 's/a/b/' src/a.ts", ["src/a.ts"]],
    ["sed --in-place --expression='s/a/b/' src/a.ts", ["src/a.ts"]],
    ["sed -n '1,5p' src/a.ts", []],
    // no file named
    ["grep -l x src | xargs sed -i '' 's/a/b/'", []],
    ["find src -name '*.ts' -exec sed -i 's/a/b/' {} +", []],
    ['for f in a b; do echo x > $f; echo y > "${f}"; done; tee "$@"; ls > >(cat)', []],
    ['echo x > "$dir/a.ts"', ["$dir/a.ts"]],
    ["", []],
    ["echo 'never closed > a.ts", []],
  ])("bashWrites %j is %j", (cmd, want) => expect(bashWrites(cmd)).toEqual(want));

  test("bashWrites reads a 200 KB command in under 50 ms", () => {
    const code = 'const f = (a) => a > 5 ? "x" : `$(y)`;\n'.repeat(5_000);
    for (const [cmd, want] of [[`cat > src/big.ts <<'EOF'\n${code}EOF`, ["src/big.ts"]], [`echo '${code}`, []], [`echo "${"(".repeat(200_000)}`, []]] as const) {
      const times = [1, 2, 3].map(() => {
        const start = performance.now();
        expect(bashWrites(cmd)).toEqual([...want]);
        return performance.now() - start;
      });
      expect(Math.min(...times)).toBeLessThan(50);
    }
  });

  test("code with > after a test run leaves it verified; a redirect after it makes it stale", () => {
    const run = { bash: "bun test", out: bunOut(5) };
    expect(verdicts("STATUS: DONE\ntests pass", [run, { bash: "bun -e 'console.log([1].map((a) => a > 5))'", out: "" }])).toEqual(["verified"]);
    expect(check("STATUS: DONE\ntests pass", [run, { bash: "echo 'a > 5' > src/a.ts", out: "" }])[0]).toMatchObject({ verdict: "untraced", why: "no tests run after last edit" });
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
