import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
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

// A test that outlives its timeout keeps running while the next test's hooks check and remove the old home. It must
// never read an empty ctx.home then: `join("", ".zshrc")` wrote into the repo root (setup.service.test.ts did).
describe("useTempHome while the next test's hooks run", () => {
  const ctx = useTempHome();
  const seen: string[] = [];
  const SAMPLE_MS = 300;

  test("a test leaves work running past its end (and spawned, so the leak guard awaits)", () => {
    Bun.spawnSync(["true"]);
    const timer = setInterval(() => seen.push(ctx.home), 1);
    setTimeout(() => clearInterval(timer), SAMPLE_MS);
  });

  test("the next test starts while that work still reads ctx.home", async () => {
    await Bun.sleep(SAMPLE_MS + 50);
  });

  test("every value it read was an absolute temp home", () => {
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((h) => !isAbsolute(h) || !/cm-home-/.test(h))).toEqual([]);
  });
});
