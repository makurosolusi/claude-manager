import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, openSync, readdirSync, readFileSync, closeSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkLifecycle } from "../src/commands/doctor.command.ts";
import { goLive } from "../src/commands/install.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { unwrapHook } from "../src/install/hook.command.form.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { exeSuffix, liveBinPath, liveExecPath, liveInfo, promoteBinary } from "../src/install/live.binary.ts";
import { hookCommand, hookGroup, sleepHooks } from "../src/policy/policy.hook.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, isWin, scriptBin } from "./test.platform.ts";

const ctx = useTempHome();
if (isWin) setDefaultTimeout(60_000); // each stand-in is compiled to an .exe there (scriptBin), several per test

/** A stand-in "binary": an executable bun script that prints `out` for --version and exits `code`. */
function standIn(name: string, out: string, code = 0): Promise<string> {
  const path = join(ctx.home, "build", name, "claude-manager");
  mkdirSync(join(path, ".."), { recursive: true });
  return scriptBin(path, `console.log(${JSON.stringify(out)});\nprocess.exit(${code});\n`);
}

test("promotion copies the binary, records live.json and only then hooks use the live path", async () => {
  const dist = await standIn("dist", "1.2.3");
  expect(liveExecPath(dist)).toBe(dist);
  const info = await promoteBinary(dist);
  expect(info).toMatchObject({ version: "1.2.3", from: dist, app: ctx.app, home: ctx.home, configDirs: [ctx.claude] });
  expect(info.sha256).toHaveLength(64);
  expect(await liveInfo()).toEqual(info);
  expect(liveExecPath(dist)).toBe(liveBinPath());
  expect(readFileSync(liveBinPath(), "utf8")).toBe(readFileSync(dist, "utf8"));
});

test("promoting the live binary itself (update --finish) leaves the running file alone: no copy, no rename aside", async () => {
  await promoteBinary(await standIn("v1", "1.0.0"));
  const before = statSync(liveBinPath());
  const info = await promoteBinary(liveBinPath()); // the finish process runs from the live path update just installed into
  expect(info).toMatchObject({ version: "1.0.0", from: liveBinPath() });
  expect(info.sha256).toHaveLength(64);
  expect(await liveInfo()).toEqual(info);
  // replaceExecutable always renames a new inode in (and on Windows an .old-* beside it); in place, neither happens.
  expect(statSync(liveBinPath()).ino).toBe(before.ino);
  expect(readdirSync(join(ctx.app, "bin")).sort()).toEqual([`claude-manager${exeSuffix()}`, "live.json"]);
});

test("a dev build never becomes live while a live copy exists", async () => {
  await promoteBinary(await standIn("release", "1.0.0"));
  const live = readFileSync(liveBinPath(), "utf8");
  // A rebuild of dist/claude-manager that then re-applies the policy (e.g. a dashboard tick) from that build.
  const dist = await standIn("dist", "9.9.9");
  expect(unwrapHook(hookCommand(dist)).command).toBe(liveBinPath());
  expect(readFileSync(liveBinPath(), "utf8")).toBe(live);
  expect((await liveInfo())?.version).toBe("1.0.0");
});

test("source runs are unaffected by a live copy: bun plus src/cli.ts", async () => {
  await promoteBinary(await standIn("release", "1.0.0"));
  const { command, args } = hookCommand(process.execPath, true);
  expect(command).toBe(process.execPath);
  expect(args.some((a) => a.endsWith(join("src", "cli.ts")))).toBe(true);
});

test("the swap is atomic: a reader holding the old inode still reads the old binary", async () => {
  await promoteBinary(await standIn("v1", "1.0.0"));
  const old = readFileSync(liveBinPath(), "utf8");
  const fd = openSync(liveBinPath(), "r");
  try {
    await promoteBinary(await standIn("v2", "2.0.0"));
    expect(readFileSync(fd, "utf8")).toBe(old);
  } finally {
    closeSync(fd);
  }
  expect(readFileSync(liveBinPath(), "utf8")).toContain("2.0.0");
});

test("promotion refuses a binary whose --version fails or prints no version, and leaves the live copy alone", async () => {
  await promoteBinary(await standIn("good", "1.0.0"));
  const live = readFileSync(liveBinPath(), "utf8");
  await expect(promoteBinary(await standIn("crash", "1.0.1", 1))).rejects.toThrow(/exited 1/);
  await expect(promoteBinary(await standIn("junk", "hello"))).rejects.toThrow(/not a version/);
  expect(readFileSync(liveBinPath(), "utf8")).toBe(live);
  expect(readdirSync(join(ctx.app, "bin")).sort()).toEqual([`claude-manager${exeSuffix()}`, "live.json"]);
});

test("an existing bin dir with a loose mode is tightened to 0700", async () => {
  const bin = join(ctx.app, "bin");
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  chmodSync(bin, 0o755); // test-only: mkdir's mode is masked, so force the loose state
  await promoteBinary(await standIn("dist", "1.2.3"));
  expectMode(bin, 0o700);
});

test("first install on an empty app dir: goLive re-points the lifecycle hooks from the downloaded file to the live path", async () => {
  const dist = await standIn("download", "1.2.3");
  const target = resolveTarget("user");
  await install(target, await loadConfig(), { mainAgent: "manager", execPath: dist }); // what install() writes before goLive
  const commands = () => {
    const hooks = JSON.parse(readFileSync(target.settingsPath, "utf8")).hooks as Record<string, { hooks: { command: string }[] }[]>;
    return ["SessionStart", "PreCompact", "Stop", "SessionEnd"].map((e) => unwrapHook(hooks[e]!.at(-1)!.hooks[0]!).command);
  };
  expect(commands()).toEqual([dist, dist, dist, dist]);
  const rec = async () => Object.values((await loadManifest()).installs)[0]!;
  expect(checkLifecycle(await rec())).toEqual([]); // no live binary yet: nothing to compare against

  await goLive(dist);
  expect(commands()).toEqual(Array(4).fill(liveBinPath()));
  expect(checkLifecycle(await rec())).toEqual([]);
  const groups = JSON.parse(readFileSync(target.settingsPath, "utf8")).hooks.SessionStart;
  expect(groups).toHaveLength(1); // replaced, not duplicated
});

test("an old install whose hooks run another binary: doctor warns, goLive (update) repairs it", async () => {
  const old = await standIn("old", "1.0.0");
  const target = resolveTarget("user");
  await install(target, await loadConfig(), { execPath: old });
  const fresh = await standIn("fresh", "1.1.0");
  await promoteBinary(fresh); // a live copy exists, but the install still points at `old`
  const warn = checkLifecycle(Object.values((await loadManifest()).installs)[0]!);
  expect(warn).toEqual([{ ok: "warn", label: expect.stringContaining(`lifecycle hooks run ${old}, not the live binary ${liveBinPath()}`) }]);
  expect(warn[0]!.label).toEndWith('Fix: run "claude-manager install"');
  await goLive(fresh);
  expect(checkLifecycle(Object.values((await loadManifest()).installs)[0]!)).toEqual([]);
});

test("install (goLive) promotes, and every hook it writes points at the live path", async () => {
  const dist = await standIn("dist", "1.2.3");
  expect(await goLive(dist)).toMatchObject({ version: "1.2.3", hostPid: null }); // no host running: nothing to restart
  expect(unwrapHook(hookGroup(dist).hooks[0]!).command).toBe(liveBinPath());
  for (const h of sleepHooks(dist)) expect(unwrapHook(h.group.hooks[0]!).command).toBe(liveBinPath());
});

test("Windows (injected platform): the live binary is claude-manager.exe; only the policy hook blocks on failure there", async () => {
  expect(liveBinPath("win32")).toBe(join(ctx.app, "bin", "claude-manager.exe"));
  expect(liveBinPath("darwin")).toBe(join(ctx.app, "bin", "claude-manager"));
  const dist = await standIn("win", "1.2.3");
  expect(hookGroup(dist, false, "win32").hooks[0]!.onFailure).toBe("block");
  expect(hookGroup(dist, false, "darwin").hooks[0]).not.toHaveProperty("onFailure");
});
