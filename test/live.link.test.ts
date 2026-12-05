import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { goLive } from "../src/commands/install.command.ts";
import { liveBinPath, promoteBinary } from "../src/install/live.binary.ts";
import { isOurLink, linkDir, linkLive, unlinkLive, unlinkLiveWindows } from "../src/install/live.link.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, isWin, posixOnly, scriptBin } from "./test.platform.ts";

// Unix installs link ~/.local/bin/claude-manager to the live binary; Windows puts the live folder on the user PATH
// instead (the injected-platform tests below), so the link tests would edit the runner's real user PATH there.
const linkTest = posixOnly("symlink in ~/.local/bin; Windows uses the user PATH").test;

const ctx = useTempHome();
if (isWin) setDefaultTimeout(60_000); // each stand-in is compiled to an .exe there (scriptBin), several per test

/** A stand-in binary that answers like claude-manager: bare semver for --version, the banner line for --help. */
function standIn(name: string, version = "1.2.3"): Promise<string> {
  const path = join(ctx.home, "build", name, "claude-manager");
  mkdirSync(join(path, ".."), { recursive: true });
  const body = `if (process.argv[2] === "--help") console.log("claude-manager ${version} — stand-in"); else console.log("${version}");`;
  return scriptBin(path, `${body}\n`);
}

/** Promotes a stand-in so the live binary exists, and returns a fresh link dir under the temp HOME. */
async function setup(): Promise<string> {
  await promoteBinary(await standIn("dist"));
  return join(ctx.home, "linkdir");
}
const target = (dir: string) => join(dir, "claude-manager");

test("the link dir defaults to ~/.local/bin and follows CLAUDE_MANAGER_INSTALL_DIR", () => {
  expect(linkDir()).toBe(join(ctx.home, ".local", "bin"));
  process.env.CLAUDE_MANAGER_INSTALL_DIR = "/somewhere/else"; // test-only; useTempHome clears it
  expect(linkDir()).toBe("/somewhere/else");
});

linkTest("creates the missing dir (0755) and the link to the live binary, and is idempotent", async () => {
  const dir = await setup();
  const lines = await linkLive({ dir, pathEnv: dir });
  expect(lines).toEqual([`Linked ${target(dir)} -> ${liveBinPath()}`]);
  expectMode(dir, 0o755);
  expect(readlinkSync(target(dir))).toBe(liveBinPath());
  expect(isOurLink(target(dir))).toBe(true);
  expect(await linkLive({ dir, pathEnv: dir })).toEqual([]); // second run: nothing to do, nothing printed
  expect(readlinkSync(target(dir))).toBe(liveBinPath());
});

linkTest("prints one copyable PATH line when the dir is off PATH, and none when it is on it", async () => {
  const dir = await setup();
  const lines = await linkLive({ dir, pathEnv: "/usr/bin:/bin" });
  expect(lines.at(-1)).toBe(`Add to your shell profile: export PATH="${dir}:$PATH"`);
  expect(lines.filter((l) => l.startsWith("Add to"))).toHaveLength(1);
  expect(await linkLive({ dir, pathEnv: `/usr/bin:${dir}` })).toEqual([]);
});

linkTest("replaces an old claude-manager regular file (an install.sh copy) and says so", async () => {
  const dir = await setup();
  mkdirSync(dir, { recursive: true });
  writeFileSync(target(dir), readFileSync(await standIn("old", "0.9.0")), { mode: 0o755 });
  const lines = await linkLive({ dir, pathEnv: dir });
  expect(lines).toEqual([`Replaced the claude-manager at ${target(dir)} with a link to ${liveBinPath()}`]);
  expect(isOurLink(target(dir))).toBe(true);
});

linkTest("replaces a symlink to another claude-manager build", async () => {
  const dir = await setup();
  mkdirSync(dir, { recursive: true });
  symlinkSync(await standIn("other", "0.8.0"), target(dir));
  await linkLive({ dir, pathEnv: dir });
  expect(readlinkSync(target(dir))).toBe(liveBinPath());
});

linkTest("refuses a foreign file, a dangling link and a directory: untouched, with a warning naming the path", async () => {
  const dir = await setup();
  mkdirSync(dir, { recursive: true });
  const foreign = "#!/bin/sh\necho not ours\n"; // test-only
  writeFileSync(target(dir), foreign, { mode: 0o755 });
  const [warn] = await linkLive({ dir, pathEnv: dir });
  expect(warn).toContain(`Warning: ${target(dir)} exists and is not claude-manager`);
  expect(readFileSync(target(dir), "utf8")).toBe(foreign);
  expect(unlinkLive(target(dir))).toBe(false);

  const dangling = join(ctx.home, "d2");
  mkdirSync(dangling);
  symlinkSync("/nonexistent/claude-manager", target(dangling));
  expect((await linkLive({ dir: dangling, pathEnv: dangling }))[0]).toContain("Warning");
  expect(readlinkSync(target(dangling))).toBe("/nonexistent/claude-manager");

  const asDir = join(ctx.home, "d3");
  mkdirSync(target(asDir), { recursive: true });
  expect((await linkLive({ dir: asDir, pathEnv: asDir }))[0]).toContain("Warning");
  expect(lstatSync(target(asDir)).isDirectory()).toBe(true);
});

linkTest("a file that hangs on --help is not claude-manager (2 s probe timeout) and is left alone", async () => {
  const dir = await setup();
  mkdirSync(dir, { recursive: true });
  writeFileSync(target(dir), "#!/bin/sh\nsleep 30\n", { mode: 0o755 }); // test-only
  const started = Date.now();
  expect((await linkLive({ dir, pathEnv: dir }))[0]).toContain("Warning");
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(lstatSync(target(dir)).isSymbolicLink()).toBe(false);
}, 20_000);

test("Windows (injected platform) puts the live folder on the user PATH instead of a link", async () => {
  const dir = await setup();
  const calls: string[] = [];
  const userPath = async (d: string, op: "add" | "remove") => (calls.push(`${op} ${d}`), calls.length === 1);
  const bin = dirname(liveBinPath("win32"));
  expect(await linkLive({ dir, platform: "win32", pathEnv: "", userPath })).toEqual([`Added ${bin} to your user PATH. Open a new terminal to run claude-manager.`]);
  expect(await linkLive({ dir, platform: "win32", pathEnv: bin, userPath })).toEqual([]); // already there and in this shell
  expect(await linkLive({ dir, platform: "win32", pathEnv: "", userPath })).toEqual([`${bin} is on your user PATH; open a new terminal to run claude-manager.`]);
  expect(await unlinkLiveWindows(userPath)).toBeNull();
  expect(calls).toEqual([`add ${bin}`, `add ${bin}`, `add ${bin}`, `remove ${bin}`]);
  expect(existsSync(dir)).toBe(false); // no link folder on Windows
});

test("Windows (injected platform): a PowerShell failure is a warning with context, never a failed install", async () => {
  const userPath = async () => {
    throw new Error("powershell exited 1: blocked by policy");
  };
  const lines = await linkLive({ platform: "win32", pathEnv: "", userPath });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith(`Warning: could not add ${dirname(liveBinPath("win32"))} to your user PATH (powershell exited 1: blocked by policy)`);
  // Uninstall too: a warning line, never a throw, so --purge-data still runs.
  expect(await unlinkLiveWindows(userPath)).toStartWith(`Warning: could not remove ${dirname(liveBinPath("win32"))} from your user PATH (powershell exited 1`);
  expect(await unlinkLiveWindows(async () => true)).toBe(`Removed ${dirname(liveBinPath("win32"))} from your user PATH`);
});

linkTest("unlink removes only a symlink to the live binary", async () => {
  const dir = await setup();
  await linkLive({ dir, pathEnv: dir });
  expect(unlinkLive(target(dir))).toBe(true);
  expect(existsSync(target(dir))).toBe(false);
  expect(unlinkLive(target(dir))).toBe(false); // already gone
  symlinkSync(await standIn("other"), target(dir));
  expect(unlinkLive(target(dir))).toBe(false); // a link to someone else's binary stays
  expect(lstatSync(target(dir)).isSymbolicLink()).toBe(true);
});

linkTest("goLive links by default (install and update share it), relinks a stale link, and link:false skips", async () => {
  const dist = await standIn("dist", "2.0.0");
  const link = target(linkDir());
  expect((await goLive(dist, { link: false })).linkLines).toEqual([]);
  expect(existsSync(link)).toBe(false);

  const first = await goLive(dist);
  expect(first.linkLines[0]).toContain(`Linked ${link}`);
  expect(isOurLink(link)).toBe(true);

  // update: a new build goes live; the link keeps resolving to the (new) live binary and is not rewritten.
  const next = await goLive(await standIn("next", "2.0.1"));
  expect(next.linkLines.filter((l) => l.startsWith("Linked") || l.startsWith("Replaced"))).toEqual([]);
  expect(isOurLink(link)).toBe(true);
  expect(Bun.spawnSync([link, "--version"]).stdout.toString().trim()).toBe("2.0.1");

  // a stale link to another build: goLive restores ours
  expect(unlinkLive(link)).toBe(true);
  symlinkSync(await standIn("stale", "1.0.0"), link);
  expect((await goLive(await standIn("again", "2.0.2"))).linkLines[0]).toContain(`Replaced the claude-manager at ${link}`);
  expect(isOurLink(link)).toBe(true);
});
