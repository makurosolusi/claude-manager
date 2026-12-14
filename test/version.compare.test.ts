import { describe, expect, test } from "bun:test";
import { compareVersions, versionDrift } from "../src/update/version.compare.ts";
import { compareVersions as viaService } from "../src/update/update.service.ts";

describe("compareVersions", () => {
  test("compares numerically, with an optional v", () => {
    expect(compareVersions("3.10.0", "3.9.9")).toBe(1);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.2.3", "1.3.0")).toBe(-1);
  });
  test("rejects a non-semver string, and update.service still exports it", () => {
    expect(() => compareVersions("dev", "1.0.0")).toThrow(/invalid version/);
    expect(viaService).toBe(compareVersions);
  });
});

describe("versionDrift", () => {
  test("behind, ahead, same, unknown", () => {
    expect(versionDrift("1.0.0", "1.1.0")).toBe("behind");
    expect(versionDrift("2.0.0", "1.1.0")).toBe("ahead");
    expect(versionDrift("1.1.0", "1.1.0")).toBeNull();
    expect(versionDrift(null, "1.1.0")).toBeNull();
    expect(versionDrift("1.1.0-rc1", "1.1.0")).toBeNull();
  });
});
