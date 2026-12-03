import { expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { updateCommand } from "../src/commands/update.command.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { isOurLink, linkPath } from "../src/install/live.link.ts";
import { RC_MARK, rcFile } from "../src/setup/setup.rc.ts";
import { appManaged } from "../src/setup/setup.state.ts";
import { removeCli, setupApply, setupRepair, setupStatus } from "../src/setup/setup.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();

/** A stand-in for the app's bundled binary: bare semver for --version, the banner for --help. */
function bundled(version = "1.2.3", app = "Applications/claude-manager.app"): string {
  const path = join(ctx.home, app, "Contents", "MacOS", "claude-manager");
  mkdirSync(join(path, ".."), { recursive: true });
  const body = `if (process.argv[2] === "--help") console.log("claude-manager ${version} — stand-in"); else console.log("${version}");`;
  writeFileSync(path, `#!${process.execPath}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const deps = (binary: string, extra: object = {}) => ({ binary, shell: "/bin/zsh", pathEnv: "/usr/bin:/bin", findClaude: async () => undefined, ...extra });
const zshrc = () => join(ctx.home, ".zshrc");

test("apply --cli links ~/.local/bin to the live copy and adds one marked profile line, once", async () => {
  const bin = bundled();
  const r = await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(r.ok).toBe(true);
  expect(readlinkSync(linkPath())).toBe(liveBinPath()); // the live copy, not the app: moving the app breaks nothing
  expect(r.status.cli.state).toBe("ok");
  expect(readFileSync(zshrc(), "utf8")).toBe(`export PATH="$HOME/.local/bin:$PATH" ${RC_MARK}\n`);
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(readFileSync(zshrc(), "utf8").split(RC_MARK).length).toBe(2); // still one line
});

test("no profile line when the folder is already on PATH or an existing profile line names it", async () => {
  const bin = bundled();
  const dir = join(ctx.home, ".local", "bin");
  await setupApply({ cli: true, claudeSetup: false }, deps(bin, { pathEnv: `${dir}:/usr/bin` }));
  expect(existsSync(zshrc())).toBe(false);
  rmSync(linkPath());
  writeFileSync(zshrc(), 'export PATH="$HOME/.local/bin:$PATH"\n');
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(readFileSync(zshrc(), "utf8")).not.toContain(RC_MARK);
});

test("remove-cli deletes the link and only its own marked line", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled()));
  writeFileSync(zshrc(), `alias ll="ls -l"\n${readFileSync(zshrc(), "utf8")}export FOO=1\n`);
  expect(await removeCli({ shell: "/bin/zsh" })).toEqual({ removedLink: true, removedRcLine: true });
  expect(existsSync(linkPath())).toBe(false);
  expect(readFileSync(zshrc(), "utf8")).toBe('alias ll="ls -l"\nexport FOO=1\n');
  expect(rcFile("/bin/fish")).toBeUndefined();
});

test("an existing manual install is reported and left alone until the owner chooses the app's", async () => {
  const bin = bundled();
  const manual = join(ctx.home, ".local", "bin", "claude-manager");
  mkdirSync(join(manual, ".."), { recursive: true });
  writeFileSync(manual, readFileSync(bundled("0.9.0", "old")), { mode: 0o755 });
  const kept = await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(kept.status.cli.state).toBe("conflict");
  expect(kept.status.cli.conflicts).toEqual([manual]);
  expect(lstatSync(manual).isSymbolicLink()).toBe(false);
  expect(kept.notes.join()).toContain("left alone");
  const replaced = await setupApply({ cli: true, claudeSetup: false, replace: true }, deps(bin));
  expect(replaced.status.cli.state).toBe("ok");
  expect(isOurLink(manual)).toBe(true);
});

test("repair puts back a deleted or dangling link, and does nothing before the app set anything up", async () => {
  const bin = bundled();
  expect(await setupRepair(deps(bin))).toEqual({ repaired: [], notes: [] });
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  rmSync(linkPath());
  expect((await setupRepair(deps(bin))).repaired).toEqual(["restored the link"]);
  expect(isOurLink(linkPath())).toBe(true);
  rmSync(linkPath());
  symlinkSync(join(ctx.home, "gone"), linkPath());
  expect((await setupRepair(deps(bin))).repaired).toEqual(["restored the link"]);
  expect((await setupStatus(deps(bin))).cli.state).toBe("ok");
});

test("repair promotes the new binary after an app update, from wherever the app moved", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled("1.2.3")));
  const moved = bundled("1.3.0", "Elsewhere/claude-manager.app");
  expect((await setupRepair(deps(moved))).repaired).toEqual(["updated the command to 1.3.0"]);
  expect(Bun.spawnSync([liveBinPath(), "--version"]).stdout.toString().trim()).toBe("1.3.0");
  expect((await setupRepair(deps(moved))).repaired).toEqual([]);
});

test("repair leaves another program at the link spot alone", async () => {
  const bin = bundled();
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  rmSync(linkPath());
  writeFileSync(linkPath(), "#!/bin/sh\necho mine\n", { mode: 0o755 });
  const r = await setupRepair(deps(bin));
  expect(r.repaired).toEqual([]);
  expect(r.notes[0]).toContain("left alone");
  expect(readFileSync(linkPath(), "utf8")).toContain("mine");
});

test("status reports Claude Code found or missing with the official install command", async () => {
  const bin = bundled();
  const missing = await setupStatus(deps(bin));
  expect(missing.claude).toMatchObject({ found: false, path: null });
  expect(missing.claude.installCommand).toContain("claude.ai/install.sh");
  expect(missing.cli.state).toBe("missing");
  expect(missing.claudeSetup.state).toBe("missing");
  const found = await setupStatus(deps(bin, { findClaude: async () => "/opt/bin/claude" }));
  expect(found.claude).toMatchObject({ found: true, path: "/opt/bin/claude" });
});

test("apply --claude-setup runs the install flow and records the app as owner", async () => {
  const bin = bundled();
  const r = await setupApply({ cli: false, claudeSetup: true }, deps(bin));
  expect(r.errors).toEqual({});
  expect(r.status.claudeSetup.state).toBe("ok");
  expect(existsSync(join(ctx.claude, "agents", "manager.md"))).toBe(true);
  expect(existsSync(liveBinPath())).toBe(true);
});

test("update refuses with a plain message when the app owns the install, and not otherwise", async () => {
  expect(await appManaged()).toBe(false); // nothing set up: update takes its normal path
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled()));
  const err = await Promise.resolve(updateCommand.run(["--check"])).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  expect((err as Error).message).toContain("the app brings new versions");
});
