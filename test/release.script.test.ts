import { describe, expect, test } from "bun:test";
import {
  bumpChangelog, bumpPackageJson, classifyFailures, EXPECTED_ASSETS, failedTestNames, parseSemver, semverGreater,
  unreleasedBody, verifyAssets,
} from "../scripts/release.lib";

const CL = "# Changelog\n\n## [Unreleased]\n\n### Added\n- thing\n\n## [1.0.0] - 2026-01-01\n\n### Added\n- old\n";
const H = "a".repeat(64);
const SUMMED = EXPECTED_ASSETS.filter((n) => n !== "install.sh" && n !== "SHA256SUMS");
const sums = (h: string) => SUMMED.map((n) => `${n === "claude-manager-linux-x64" ? h : H}  ${n}`).join("\n") + "\n";
const assets = (digest: string) => EXPECTED_ASSETS.map((name) => ({
  name, digest: name === "install.sh" || name === "SHA256SUMS" ? null : `sha256:${name === "claude-manager-linux-x64" ? digest : H}`,
}));

describe("semver", () => {
  test("parse and compare", () => {
    expect(parseSemver("3.22.0")).toEqual([3, 22, 0]);
    for (const bad of ["v3.22.0", "3.22", "3.22.0-rc1", "03.1.1"]) expect(parseSemver(bad)).toBeNull();
    expect(semverGreater("3.22.0", "3.21.9")).toBe(true);
    expect(semverGreater("3.10.0", "3.9.0")).toBe(true);
    expect(semverGreater("3.21.0", "3.21.0")).toBe(false);
  });
  test("package.json bump touches only the top-level version", () => {
    const pkg = '{\n  "name": "x",\n  "version": "3.21.0",\n  "dep": {\n    "version": "1.0.0"\n  }\n}\n';
    expect(bumpPackageJson(pkg, "3.22.0")).toBe(pkg.replace("3.21.0", "3.22.0"));
  });
});

describe("changelog", () => {
  test("moves Unreleased notes under the new version with a fresh empty Unreleased", () => {
    const out = bumpChangelog(CL, "1.1.0", "2026-12-11");
    expect(out).toContain("## [Unreleased]\n\n## [1.1.0] - 2026-12-11\n\n### Added\n- thing");
    expect(out).toContain("## [1.0.0] - 2026-01-01");
    expect(unreleasedBody(out)).toBe("");
  });
  test("empty or missing Unreleased is refused", () => {
    expect(() => bumpChangelog("## [Unreleased]\n\n## [1.0.0] - x\n- a\n", "1.1.0", "d")).toThrow();
    expect(() => bumpChangelog("# nothing\n", "1.1.0", "d")).toThrow();
  });
});

describe("flakes", () => {
  const log = "check (2)\ttest\t2026-12-11T10:00:00Z \x1b[31m(fail) hook perf p95 stays low [812.00ms]\x1b[0m\n(pass) ok [1ms]\n";
  test("extracts failed names from a log", () => {
    expect(failedTestNames(log)).toEqual(["hook perf p95 stays low"]);
  });
  test("a passing test whose name quotes (fail) is not a failure; a plain (fail) line is", () => {
    const pass = "check (2)\tRun bun scripts/test.shard.ts 2 4\t2026-12-22T02:06:54.1810586Z (pass) hintOfLine > test failure: (fail) math > adds [0.5ms] [0.17ms]";
    expect(failedTestNames(pass)).toEqual([]);
    expect(failedTestNames("(fail) math > adds [6.84ms]\n")).toEqual(["math > adds"]);
  });
  test("reruns only when every failure is a known flake", () => {
    expect(classifyFailures(["hook perf p95 stays low", "Browse shows credential dot-dirs"]).rerun).toBe(true);
    expect(classifyFailures(["hook perf p95 stays low", "real bug"])).toEqual({ rerun: false, unknown: ["real bug"] });
    expect(classifyFailures([]).rerun).toBe(false);
  });
});

describe("asset verification", () => {
  test("matching digests pass; install.sh may be absent from SHA256SUMS", () => {
    expect(verifyAssets(assets(H), sums(H))).toEqual([]);
  });
  test("every binary must come with its .parts", () => {
    const without = assets(H).filter((a) => !a.name.endsWith(".parts"));
    expect(verifyAssets(without, sums(H)).filter((p) => p.startsWith("missing asset"))).toEqual(
      EXPECTED_ASSETS.filter((n) => /^claude-manager-(darwin|linux|windows)-(x64|arm64)(\.exe)?$/.test(n)).map((n) => `missing asset ${n}.parts`),
    );
  });
  test("reports digest mismatch, missing asset and missing digest", () => {
    expect(verifyAssets(assets("b".repeat(64)), sums(H)).join("\n")).toContain("claude-manager-linux-x64 digest");
    expect(verifyAssets(assets(H).slice(1), sums(H))[0]).toBe("missing asset claude-manager-darwin-arm64");
    expect(verifyAssets(assets(H).map((a) => (a.name === "install.ps1" ? { name: a.name } : a)), sums(H))[0]).toContain("no digest");
  });
});
