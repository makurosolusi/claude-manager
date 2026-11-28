import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { useTempHome } from "./test.home.ts";

describe("useTempHome", () => {
  const ctx = useTempHome();
  const seen: { home: string | undefined; exists: boolean; app: string | undefined }[] = [];
  // Registered after useTempHome: a host/daemon shutdown hook looks like this and must still see a live HOME.
  afterEach(() => {
    seen.push({ home: process.env.HOME, exists: existsSync(process.env.HOME ?? "/nonexistent"), app: process.env.CLAUDE_MANAGER_HOME });
  });

  test("first test runs inside the temp home", () => {
    expect(process.env.HOME).toBe(ctx.home);
    expect(process.env.CLAUDE_MANAGER_HOME).toBe(ctx.app);
  });

  test("a later afterEach hook saw the temp home still present", () => {
    expect(seen).toHaveLength(1);
    expect(seen[0]!.exists).toBe(true);
    expect(seen[0]!.home).toMatch(/cm-home-/);
    expect(seen[0]!.app).toContain(".claude-manager");
  });

  test("the previous temp home is removed by the next beforeEach", () => {
    expect(existsSync(seen[0]!.home!)).toBe(false);
    expect(existsSync(ctx.home)).toBe(true);
  });
});
