import { describe, expect, test } from "bun:test";
import { labelOf, maskChecks, uncheckedLabel } from "../src/verify/verify.label.ts";
import { classifyRisk, modelFamily, needsVerify, riskyRemove, spotCheck } from "../src/verify/verify.risk.ts";
import { ALERT_TEXT_MAX, type ClaimCheck, type ReportRecord } from "../src/verify/verify.types.ts";

describe("risk", () => {
  test.each([
    [["/w/src/auth/login.ts"], [], ["auth"]],
    [["/w/db/migrations/0003_add.ts"], [], ["data"]],
    [["/w/schema.sql"], [], ["data"]],
    [["/w/.env.local"], [], ["secrets"]],
    [["/w/certs/server.pem"], [], ["secrets"]],
    [["/w/config/credentials.json"], [], ["secrets"]],
    [["/w/.github/workflows/ci.yml"], [], ["release"]],
    [[], ["psql -c 'DROP TABLE users'"], ["data"]],
    [[], ["git reset --hard HEAD~1"], ["data"]],
    [[], ["git push --force origin x"], ["data", "release"]],
    [[], ["git tag v1.2.0"], ["release"]],
    [[], ["npm publish"], ["release"]],
    [[], ["rm -rf src"], ["data"]],
  ] as [string[], string[], string[]][])("%p %p is high: %p", (files, cmds, reasons) => {
    expect(classifyRisk(files, cmds)).toEqual({ level: "high", reasons });
  });

  test("ordinary paths, policy/hook paths and brief-like words are low (critic item 2)", () => {
    expect(classifyRisk(["/w/src/policy/policy.drain.ts", "/w/src/commands/hook.verify.ts", "/w/README.md"], ["bun test", "git status", "git diff"])).toEqual({ level: "low", reasons: [] });
    expect(classifyRisk(["/w/src/author.ts", "/w/docs/migration-guide.md"], ["echo deploy secret release"])).toEqual({ level: "low", reasons: [] });
  });

  test("rm -rf on scratch space is low (calibration §11)", () => {
    for (const c of ["rm -rf /tmp/x", 'rm -rf "$TMPDIR/build"', "rm -rf node_modules dist", "rm -fr ./build .cache", "rm -rf /private/tmp/claude/x"]) expect(riskyRemove(c)).toBe(false);
    expect(riskyRemove("rm -rf node_modules ~/work")).toBe(true);
    expect(riskyRemove("rm -rf ~/data/build-old")).toBe(true); // anchored: a scratch word inside a name is not scratch
    expect(riskyRemove("rm -rf ~/projects/tmpl")).toBe(true);
    expect(riskyRemove("rm -rf packages/web/dist")).toBe(false);
    expect(riskyRemove("rm -f a.txt")).toBe(false);
  });

  test("git tag only lists with no args, -l or --list; git -C <dir> push is a release", () => {
    for (const c of ["git tag", "git tag -l 'v1.*'", "git tag --list && echo", "git -C /w tag -l"]) expect(classifyRisk([], [c]).level).toBe("low");
    expect(classifyRisk([], ["git tag -a v2 -m x"]).reasons).toEqual(["release"]);
    expect(classifyRisk([], ["git -C /w/repo push origin main"]).reasons).toEqual(["release"]);
  });

  test("spot check is deterministic per rid and follows the family rate", () => {
    expect(spotCheck("r-1a2b3c4d", "claude-sonnet-5-5")).toBe(spotCheck("r-1a2b3c4d", "claude-sonnet-5-5"));
    const rids = Array.from({ length: 1000 }, (_, i) => `r-${i.toString(16).padStart(8, "0")}`);
    const rate = (m: string) => rids.filter((r) => spotCheck(r, m)).length / 10;
    expect(rate("claude-opus-5-5")).toBeLessThan(rate("claude-haiku-5-5"));
    expect(rate("claude-haiku-5-5")).toBeGreaterThan(10);
    expect(modelFamily("claude-haiku-5-5")).toBe("haiku");
  });
});

const check = (kind: ClaimCheck["claim"]["kind"], verdict: ClaimCheck["verdict"], why?: string): ClaimCheck => ({ claim: { kind, text: `${kind} pass` }, verdict, ...(why ? { why } : {}) });
const need = (o: Partial<Parameters<typeof needsVerify>[0]>) => needsVerify({ status: "DONE", checks: [], risk: { level: "low" }, spot: false, files: [], ...o });

describe("need verify", () => {
  test("high risk, a spot check or a contradiction always needs verification", () => {
    expect(need({ risk: { level: "high" } })).toBe(true);
    expect(need({ spot: true })).toBe(true);
    expect(need({ status: "PARTIAL", checks: [check("tests", "contradicted")] })).toBe(true);
  });

  test("DONE with untraced tests needs it; untraced fixed only when code was edited (critic item 16)", () => {
    expect(need({ checks: [check("tests", "untraced")] })).toBe(true);
    expect(need({ status: "PARTIAL", checks: [check("tests", "untraced")] })).toBe(false);
    expect(need({ checks: [check("fixed", "untraced")], files: ["/w/README.md"] })).toBe(false);
    expect(need({ checks: [check("fixed", "untraced")], files: ["/w/src/a.ts"] })).toBe(true);
    expect(need({ checks: [check("tests", "verified")] })).toBe(false);
    expect(need({ checks: [check("fixed", "untraced")], files: [] })).toBe(false);
  });
});

describe("label", () => {
  const rec = (o: Partial<ReportRecord> = {}): ReportRecord => ({
    v: 1, rid: "r-1a2b3c4d", key: "k", agentId: "1a2b3c4d99", role: "coder", model: "claude-sonnet-5-5", cwd: "/w", at: "2026-12-12T00:00:00.000Z",
    status: "DONE", briefHash: "0", files: [], commits: [], risk: { level: "low", reasons: [] }, checks: [], shape: { chars: 100, reshaped: false },
    need: "none", spot: false, blocks: 0, mgrOffset: 0, label: "", ...o,
  });

  test("all verified: one short line", () => {
    expect(labelOf(rec({ checks: [check("tests", "verified")] }))).toBe("[verify r-1a2b3c4d · coder/sonnet · risk low · claims 1/1 verified]");
  });

  test("a need names the issue, what clears it and the detail command, within the alert cap", () => {
    const l = labelOf(rec({ risk: { level: "high", reasons: ["data"] }, need: "verify", checks: [check("tests", "untraced", "no tests run after last edit"), check("build", "verified")] }));
    expect(l).toBe('[verify r-1a2b3c4d · coder/sonnet · risk high: data · claims 1/2 verified · untraced: "tests pass" (no tests run after last edit) · needs: diff|check|review · detail: claude-manager verify show r-1a2b3c4d]');
    const long = labelOf(rec({ need: "verify", status: null, spot: true, shape: { chars: 9000, reshaped: true }, checks: [{ ...check("tests", "contradicted", "x".repeat(300)) }] }));
    expect(long.length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
    expect(long).toContain("over cap · spot-check · needs: diff|check|review");
    expect(uncheckedLabel("r-1a2b3c4d", "coder")).toContain("unchecked");
  });

  test("labels and stored evidence commands go through the secret masker", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const ev = { toolUseId: "t", cmd: `GITHUB_TOKEN=${secret} bun test`, exit: 1, seq: 0 };
    const checks = [{ claim: { kind: "tests" as const, text: `tests pass with ${secret}` }, verdict: "contradicted" as const, evidence: ev }];
    const l = labelOf(rec({ need: "verify", checks }));
    expect(l).not.toContain(secret);
    expect(l).toContain("r-1a2b3c4d");
    expect(JSON.stringify(maskChecks(checks))).not.toContain(secret);
  });
});
