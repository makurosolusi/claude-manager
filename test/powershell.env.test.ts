import { afterEach, expect, test } from "bun:test";
import { launchSpec } from "../src/machine/launch.win.ts";
import { windowsPowerShellEnv } from "../src/machine/powershell.env.ts";
import { defaultDeps } from "../src/service/service.manager.ts";
import { defaultReadyDeps } from "../src/setup/setup.ready.deps.ts";
import { posixOnly } from "./test.platform.ts";

const unix = posixOnly("sh stands for PowerShell");
const SEVEN = "C:\\Program Files\\PowerShell\\7\\Modules"; // test-only
const before = process.env.PSModulePath;
afterEach(() => {
  if (before === undefined) delete process.env.PSModulePath;
  else process.env.PSModulePath = before;
});

test("the module folders of PowerShell 7 are left out, however the name is written, and nothing else", () => {
  const env = { PSModulePath: SEVEN, PSMODULEPATH: SEVEN, Path: "C:\\Windows", PSModulePathX: "stays" };
  expect(windowsPowerShellEnv(env)).toEqual({ Path: "C:\\Windows", PSModulePathX: "stays" });
  expect(env.PSModulePath).toBe(SEVEN);
});

test("a hidden start of the dashboard or host does not pass them on", () => {
  const { env } = launchSpec(["cm.exe"], { cwd: "C:\\", env: { PSModulePath: SEVEN, KEEP: "1" }, log: null, out: "C:\\pid" });
  expect(env.KEEP).toBe("1");
  expect(Object.keys(env)).not.toContain("PSModulePath");
});

unix.test("neither Claude Code's installer nor the service commands get them", async () => {
  process.env.PSModulePath = SEVEN;
  const look = ["sh", "-c", 'test -z "${PSModulePath:-}" && test -n "$PATH"'];
  expect(await Bun.spawn(look, { env: process.env }).exited).toBe(1); // the look itself finds it when it is there
  expect(await defaultReadyDeps(false).runInstaller(look, true)).toBe(0);
  expect((await defaultDeps().run(look)).code).toBe(0);
});
