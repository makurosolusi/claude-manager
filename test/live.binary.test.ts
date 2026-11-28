import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, openSync, readdirSync, readFileSync, closeSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goLive } from "../src/commands/install.command.ts";
import { liveBinPath, liveExecPath, liveInfo, promoteBinary } from "../src/install/live.binary.ts";
import { hookCommand, hookGroup, sleepHooks } from "../src/policy/policy.hook.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

/** A stand-in "binary": an executable bun script that prints `out` for --version and exits `code`. */
function standIn(name: string, out: string, code = 0): string {
  const path = join(ctx.home, "build", name, "claude-manager");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!${process.execPath}\nconsole.log(${JSON.stringify(out)});\nprocess.exit(${code});\n`);
  chmodSync(path, 0o755);
  return path;
}

test("promotion copies the binary, records live.json and only then hooks use the live path", async () => {
  const dist = standIn("dist", "1.2.3");
  expect(liveExecPath(dist)).toBe(dist);
  const info = await promoteBinary(dist);
  expect(info).toMatchObject({ version: "1.2.3", from: dist });
  expect(info.sha256).toHaveLength(64);
  expect(await liveInfo()).toEqual(info);
  expect(liveExecPath(dist)).toBe(liveBinPath());
  expect(readFileSync(liveBinPath(), "utf8")).toBe(readFileSync(dist, "utf8"));
});

test("a dev build never becomes live while a live copy exists", async () => {
  await promoteBinary(standIn("release", "1.0.0"));
  const live = readFileSync(liveBinPath(), "utf8");
  // A rebuild of dist/claude-manager that then re-applies the policy (e.g. a dashboard tick) from that build.
  const dist = standIn("dist", "9.9.9");
  expect(hookCommand(dist).command).toBe(liveBinPath());
  expect(readFileSync(liveBinPath(), "utf8")).toBe(live);
  expect((await liveInfo())?.version).toBe("1.0.0");
});

test("source runs are unaffected by a live copy: bun plus src/cli.ts", async () => {
  await promoteBinary(standIn("release", "1.0.0"));
  const { command, args } = hookCommand(process.execPath, true);
  expect(command).toBe(process.execPath);
  expect(args.some((a) => a.endsWith(join("src", "cli.ts")))).toBe(true);
});

test("the swap is atomic: a reader holding the old inode still reads the old binary", async () => {
  await promoteBinary(standIn("v1", "1.0.0"));
  const old = readFileSync(liveBinPath(), "utf8");
  const fd = openSync(liveBinPath(), "r");
  try {
    await promoteBinary(standIn("v2", "2.0.0"));
    expect(readFileSync(fd, "utf8")).toBe(old);
  } finally {
    closeSync(fd);
  }
  expect(readFileSync(liveBinPath(), "utf8")).toContain("2.0.0");
});

test("promotion refuses a binary whose --version fails or prints no version, and leaves the live copy alone", async () => {
  await promoteBinary(standIn("good", "1.0.0"));
  const live = readFileSync(liveBinPath(), "utf8");
  await expect(promoteBinary(standIn("crash", "1.0.1", 1))).rejects.toThrow(/exited 1/);
  await expect(promoteBinary(standIn("junk", "hello"))).rejects.toThrow(/not a version/);
  expect(readFileSync(liveBinPath(), "utf8")).toBe(live);
  expect(readdirSync(join(ctx.app, "bin")).sort()).toEqual(["claude-manager", "live.json"]);
});

test("an existing bin dir with a loose mode is tightened to 0700", async () => {
  const bin = join(ctx.app, "bin");
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  chmodSync(bin, 0o755); // test-only: mkdir's mode is masked, so force the loose state
  await promoteBinary(standIn("dist", "1.2.3"));
  expect(statSync(bin).mode & 0o777).toBe(0o700);
});

test("install (goLive) promotes, and every hook it writes points at the live path", async () => {
  const dist = standIn("dist", "1.2.3");
  expect((await goLive(dist)).version).toBe("1.2.3");
  expect(hookGroup(dist).hooks[0]!.command).toBe(liveBinPath());
  for (const h of sleepHooks(dist)) expect(h.group.hooks[0]!.command).toBe(liveBinPath());
});
