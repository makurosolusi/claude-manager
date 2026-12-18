import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { setupSteps } from "../scripts/ci.setup";
import { FEEDBACK_BINARIES } from "../scripts/release.feedback.build";
import { relayTestFiles } from "../scripts/release.preflight";

const ROOT = join(import.meta.dir, "..");

describe("ci.setup", () => {
  test("installs root deps, then feedback-server deps, then builds its console bundle", () => {
    const steps = setupSteps("/repo");
    expect(steps.map((s) => [s.cwd, s.cmd.join(" ")])).toEqual([
      ["/repo", "bun install --frozen-lockfile"],
      [join("/repo", "feedback-server"), "bun install --frozen-lockfile"],
      [join("/repo", "feedback-server"), "bun run build:console"],
    ]);
  });

  test("the workflows call it instead of their own install steps", async () => {
    for (const f of ["ci.yml", "release.yml"]) {
      const yml = await Bun.file(join(ROOT, ".github", "workflows", f)).text();
      expect(yml).toContain("bun scripts/ci.setup.ts");
      expect(yml).not.toContain("build:console");
    }
  });
});

describe("release preflight", () => {
  test("selects the peers test files, which start the relay", () => {
    const files = relayTestFiles(ROOT);
    expect(files).toContain(join("test", "peers.link.test.ts"));
    expect(files.every((f) => /peers\./.test(f) && !f.includes("helpers"))).toBe(true);
  });

  test("feedback binaries are the android and linux-arm64 builds", () => {
    expect(FEEDBACK_BINARIES.map((b) => b.script)).toEqual(["build:android", "build:linux-arm64"]);
  });
});
