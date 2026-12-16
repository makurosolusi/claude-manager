import { afterEach, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { resetFsSafe } from "../src/host/fs.safe.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A manager's cwd is looked at through fs.safe once a cap slot is held; a cwd that is wrong by its shape is refused
// before that, so it never suspends a quiet manager to make room.

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  resetFsSafe();
});
const home = useTempHome();

test("at the cap, a bad cwd gives 400 and nothing is suspended", async () => {
  const s = setup({ settings: { hostMaxManagers: 1 } });
  const m = await s.reg.start({ cwd: projectIn(home.home, "a") });
  for (const cwd of ["relative/project", "/with\0nul"]) {
    const err = await s.reg.start({ cwd, separate: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).message).toContain("must be an absolute path");
  }
  expect(one(s.reg, m.id).status).not.toBe("suspended");
  expect(s.children).toHaveLength(1);
});
