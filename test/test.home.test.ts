import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { useTempHome } from "./test.home.ts";

// Every check holds whichever test runs first: the state of one test is looked at by the hooks around the next one.
describe("useTempHome", () => {
  const ctx = useTempHome();
  let last: string | undefined;
  // Registered after useTempHome: a host/daemon shutdown hook looks like this and must still see a live HOME.
  afterEach(() => {
    expect(process.env.HOME).toBe(ctx.home);
    expect(process.env.HOME).toMatch(/cm-home-/);
    expect(existsSync(ctx.home)).toBe(true);
    expect(process.env.CLAUDE_MANAGER_HOME).toContain(".claude-manager");
    last = ctx.home;
  });

  for (const n of [1, 2]) {
    test(`test ${n} runs inside its own temp home; the previous one is gone`, () => {
      expect(process.env.HOME).toBe(ctx.home);
      expect(process.env.CLAUDE_MANAGER_HOME).toBe(ctx.app);
      expect(existsSync(ctx.home)).toBe(true);
      expect(ctx.home).not.toBe(last ?? "");
      expect(last !== undefined && existsSync(last)).toBe(false);
    });
  }
});
