import { expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { isOurLink, linkPath } from "../src/install/live.link.ts";
import { addRcLine, RC_MARK, rcFile, removeRcLine } from "../src/setup/setup.rc.ts";
import { appManaged, assertUpdatableHere, findClaude, isTransientPath } from "../src/setup/setup.state.ts";
import { removeCli, setupApply, setupRepair, setupStatus } from "../src/setup/setup.service.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
/** The test's temp HOME; refuses an empty or relative one, which would make every `join(home(), …)` write into the cwd. */
function home(): string {
  if (!isAbsolute(ctx.home)) throw new Error(`setup tests need an absolute temp HOME, got ${JSON.stringify(ctx.home)}; refusing to write into the cwd`);
  return ctx.home;
}
// The macOS app's setup: a ~/.local/bin link and shell profile lines (setup.rc.ts has none on Windows, which puts the
// live folder on the user PATH instead: live.link.test.ts). The injected-platform checks run on the Unix hosts.
const unix = posixOnly("the app's ~/.local/bin link and shell profiles");

/** A stand-in for the app's bundled binary: bare semver for --version, the banner for --help. */
function bundled(version = "1.2.3", app = "Applications/claude-manager.app"): string {
  const path = join(home(), app, "Contents", "MacOS", "claude-manager");
  mkdirSync(join(path, ".."), { recursive: true });
  const body = `if (process.argv[2] === "--help") console.log("claude-manager ${version} — stand-in"); else console.log("${version}");`;
  writeFileSync(path, `#!${process.execPath}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const deps = (binary: string, extra: object = {}) => ({ binary, shell: "/bin/zsh", pathEnv: "/usr/bin:/bin", findClaude: async () => undefined, ...extra });
const zshrc = () => join(home(), ".zshrc");

test("every path here is under an absolute temp HOME, never the cwd", () => {
  expect(isAbsolute(home())).toBe(true);
  expect(home().startsWith(process.cwd())).toBe(false);
  expect(process.env.HOME).toBe(home());
});

unix.test("apply --cli links ~/.local/bin to the live copy and adds one marked profile line, once", async () => {
  const bin = bundled();
  const r = await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(r.ok).toBe(true);
  expect(readlinkSync(linkPath())).toBe(liveBinPath()); // the live copy, not the app: moving the app breaks nothing
  expect(r.status.cli.state).toBe("ok");
  expect(readFileSync(zshrc(), "utf8")).toBe(`export PATH="$HOME/.local/bin:$PATH" ${RC_MARK}\n`);
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(readFileSync(zshrc(), "utf8").split(RC_MARK).length).toBe(2); // still one line
});

unix.test("no profile line when the folder is already on PATH or an existing profile line names it", async () => {
  const bin = bundled();
  const dir = join(home(), ".local", "bin");
  await setupApply({ cli: true, claudeSetup: false }, deps(bin, { pathEnv: `${dir}:/usr/bin` }));
  expect(existsSync(zshrc())).toBe(false);
  rmSync(linkPath());
  writeFileSync(zshrc(), 'export PATH="$HOME/.local/bin:$PATH"\n');
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  expect(readFileSync(zshrc(), "utf8")).not.toContain(RC_MARK);
});

unix.test("remove-cli deletes the link and only its own marked line", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled()));
  writeFileSync(zshrc(), `alias ll="ls -l"\n${readFileSync(zshrc(), "utf8")}export FOO=1\n`);
  expect(await removeCli()).toEqual({ removedLink: true, removedRcLine: true });
  expect(existsSync(linkPath())).toBe(false);
  expect(readFileSync(zshrc(), "utf8")).toBe('alias ll="ls -l"\nexport FOO=1\n');
  expect(rcFile("/bin/fish")).toBeUndefined();
});

unix.test("an existing manual install is reported and left alone until the owner chooses the app's", async () => {
  const bin = bundled();
  const manual = join(home(), ".local", "bin", "claude-manager");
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
  const saved = readdirSync(join(manual, "..")).filter((f) => f.startsWith("claude-manager.backup-"));
  expect(saved).toHaveLength(1); // the owner's old copy is kept
  expect(readFileSync(join(manual, "..", saved[0]!), "utf8")).toContain("0.9.0");
});

unix.test("repair puts back a deleted or dangling link, and does nothing before the app set anything up", async () => {
  const bin = bundled();
  expect(await setupRepair(deps(bin))).toEqual({ repaired: [], notes: [] });
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  rmSync(linkPath());
  expect((await setupRepair(deps(bin))).repaired).toEqual(["restored the link"]);
  expect(isOurLink(linkPath())).toBe(true);
  // Our own link left dangling by a deleted live copy: the live copy comes back first, then the link works again.
  rmSync(liveBinPath());
  expect((await setupRepair(deps(bin))).repaired).toEqual(["restored the command"]);
  expect((await setupStatus(deps(bin))).cli.state).toBe("ok");
});

unix.test("someone else's dangling link is reported and left alone, never deleted", async () => {
  const bin = bundled();
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  rmSync(linkPath());
  symlinkSync(join(home(), "gone"), linkPath());
  const r = await setupRepair(deps(bin));
  expect(r.repaired).toEqual([]);
  expect(r.notes[0]).toContain("left alone");
  expect(readlinkSync(linkPath())).toBe(join(home(), "gone"));
  expect((await setupStatus(deps(bin))).cli.state).toBe("blocked");
  const applied = await setupApply({ cli: true, claudeSetup: false, replace: true }, deps(bin));
  expect(applied.notes.join()).toContain("left alone");
  expect(readlinkSync(linkPath())).toBe(join(home(), "gone"));
});

unix.test("a file at the link spot that is not claude-manager is blocked, not replaced, not marked done", async () => {
  const bin = bundled();
  mkdirSync(join(linkPath(), ".."), { recursive: true });
  writeFileSync(linkPath(), "#!/bin/sh\necho other tool\n", { mode: 0o755 });
  const r = await setupApply({ cli: true, claudeSetup: false, replace: true }, deps(bin));
  expect(r.status.cli.state).toBe("blocked");
  expect(readFileSync(linkPath(), "utf8")).toContain("other tool");
  expect(existsSync(join(ctx.app, "setup.json"))).toBe(false);
});

unix.test("repair promotes the new binary after an app update, from wherever the app moved", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled("1.2.3")));
  const moved = bundled("1.3.0", "Elsewhere/claude-manager.app");
  expect((await setupRepair(deps(moved))).repaired).toEqual(["updated the command to 1.3.0"]);
  expect(Bun.spawnSync([liveBinPath(), "--version"]).stdout.toString().trim()).toBe("1.3.0");
  expect((await setupRepair(deps(moved))).repaired).toEqual([]);
});

unix.test("repair leaves another program at the link spot alone", async () => {
  const bin = bundled();
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  rmSync(linkPath());
  writeFileSync(linkPath(), "#!/bin/sh\necho mine\n", { mode: 0o755 });
  const r = await setupRepair(deps(bin));
  expect(r.repaired).toEqual([]);
  expect(r.notes[0]).toContain("left alone");
  expect(readFileSync(linkPath(), "utf8")).toContain("mine");
});

unix.test("status reports Claude Code found or missing with the official install command", async () => {
  const bin = bundled();
  const missing = await setupStatus(deps(bin));
  expect(missing.claude).toMatchObject({ found: false, path: null });
  expect(missing.claude.installCommand).toContain("claude.ai/install.sh");
  expect(missing.cli.state).toBe("missing");
  expect(missing.claudeSetup.state).toBe("missing");
  const found = await setupStatus(deps(bin, { findClaude: async () => "/opt/bin/claude" }));
  expect(found.claude).toMatchObject({ found: true, path: "/opt/bin/claude" });
});

unix.test("apply --claude-setup runs the install flow and records the app as owner", async () => {
  const bin = bundled();
  const r = await setupApply({ cli: false, claudeSetup: true }, deps(bin));
  expect(r.errors).toEqual({});
  expect(r.status.claudeSetup.state).toBe("ok");
  expect(existsSync(join(ctx.claude, "agents", "manager.md"))).toBe(true);
  expect(existsSync(liveBinPath())).toBe(true);
});

unix.test("update hands over to the app only for the app's own program; --check and foreign binaries go on", async () => {
  const bin = bundled();
  expect(await appManaged(bin)).toBe(true); // inside an app bundle
  await assertUpdatableHere(false, "/usr/bin/true"); // nothing set up yet: normal update
  await setupApply({ cli: true, claudeSetup: false }, deps(bin));
  const err = await assertUpdatableHere(false, liveBinPath()).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  expect((err as Error).message).toContain("the app brings new versions");
  await expect(assertUpdatableHere(true, liveBinPath())).resolves.toBeUndefined(); // --check only reports
  const foreign = join(home(), "elsewhere", "claude-manager"); // installed another way: the owner's to update
  mkdirSync(join(foreign, ".."), { recursive: true });
  writeFileSync(foreign, "#!/bin/sh\n", { mode: 0o755 });
  await expect(assertUpdatableHere(false, foreign)).resolves.toBeUndefined();
  expect(await appManaged(foreign)).toBe(false);
});

unix.test("findClaude falls back to ~/.local/bin/claude and ~/.claude/local/claude when the login shell cannot see them", async () => {
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin"; // test-only: what a GUI app gets, without the developer's own claude
  try {
    await findsUnderTempHome();
  } finally {
    process.env.PATH = path;
  }
});

unix.test("findClaude on Windows (injected) asks no login shell: the resolver's answer is the whole answer", async () => {
  const path = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin"; // test-only: no claude on PATH
  const marker = join(home(), "shell-ran");
  const shell = join(home(), "fake-shell");
  writeFileSync(shell, `#!/bin/sh\n: > ${JSON.stringify(marker)}\necho /opt/claude/bin/claude\n`, { mode: 0o755 }); // test-only
  try {
    expect(await findClaude(shell, "darwin")).toBe("/opt/claude/bin/claude"); // the fake shell does answer elsewhere
    rmSync(marker);
    expect(await findClaude(shell, "win32")).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  } finally {
    process.env.PATH = path;
  }
});

async function findsUnderTempHome() {
  expect(await findClaude("/usr/bin/false")).toBeUndefined();
  const local = join(home(), ".local", "bin", "claude");
  mkdirSync(join(local, ".."), { recursive: true });
  writeFileSync(local, "#!/bin/sh\n", { mode: 0o755 });
  expect(await findClaude("/usr/bin/false")).toBe(local);
  rmSync(local);
  const old = join(home(), ".claude", "local", "claude");
  mkdirSync(join(old, ".."), { recursive: true });
  writeFileSync(old, "#!/bin/sh\n", { mode: 0o755 });
  expect(await findClaude("/usr/bin/false")).toBe(old);
}

unix.test("repair while sleep mode is on skips the update with a note and changes nothing", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled("1.2.3")));
  const asleep = async () => {
    throw new CliError("sleep mode is on until 23:00");
  };
  const r = await setupRepair(deps(bundled("1.3.0", "New/claude-manager.app"), { assertAwake: asleep }));
  expect(r.repaired).toEqual([]);
  expect(r.notes[0]).toContain("sleep mode is on");
  expect(Bun.spawnSync([liveBinPath(), "--version"]).stdout.toString().trim()).toBe("1.2.3");
});

unix.test("repair never downgrades and never records a disk image or translocated path", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled("1.3.0")));
  const older = bundled("1.2.0", "AppTranslocation/ABC/d/claude-manager.app");
  expect(isTransientPath(older)).toBe(true);
  expect(isTransientPath("/Volumes/claude-manager/claude-manager.app/Contents/MacOS/claude-manager")).toBe(true);
  expect(isTransientPath("/Applications/claude-manager.app/Contents/MacOS/claude-manager")).toBe(false);
  expect((await setupRepair(deps(older))).repaired).toEqual([]); // 1.2.0 < live 1.3.0
  expect(Bun.spawnSync([liveBinPath(), "--version"]).stdout.toString().trim()).toBe("1.3.0");
  const newer = bundled("1.4.0", "AppTranslocation/XYZ/d/claude-manager.app");
  expect((await setupRepair(deps(newer))).repaired).toEqual(["updated the command to 1.4.0"]);
  const state = JSON.parse(readFileSync(join(ctx.app, "setup.json"), "utf8"));
  expect(state.app).not.toContain("AppTranslocation");
  rmSync(join(ctx.app, "setup.json")); // a first setup straight from the disk image
  const fresh = await setupApply({ cli: true, claudeSetup: false }, deps(newer));
  expect(fresh.ok).toBe(true);
  expect(JSON.parse(readFileSync(join(ctx.app, "setup.json"), "utf8")).app).toBeNull();
});

unix.test("bash profile: .bash_profile when it exists, else .profile; fish gets none", () => {
  expect(rcFile("/bin/bash")).toBe(join(home(), ".profile"));
  writeFileSync(join(home(), ".bash_profile"), "");
  expect(rcFile("/bin/bash")).toBe(join(home(), ".bash_profile"));
});

unix.test("remove-cli looks in every profile, edits a symlinked one in place and keeps the rest byte for byte", async () => {
  await setupApply({ cli: true, claudeSetup: false }, deps(bundled()));
  // zsh line moves into a dotfiles repo behind a symlink, and a bash .profile has one with no trailing newline
  const repo = join(home(), "dotfiles", "zshrc");
  mkdirSync(join(repo, ".."), { recursive: true });
  writeFileSync(repo, `alias a=b\n${readFileSync(zshrc(), "utf8")}export Z=1\n`);
  rmSync(zshrc());
  symlinkSync(repo, zshrc());
  const profile = join(home(), ".profile");
  addRcLine(profile, join(home(), ".local", "bin"));
  writeFileSync(profile, `export A=1\n${readFileSync(profile, "utf8").trimEnd()}`); // marked line is last, no newline
  expect(await removeCli()).toEqual({ removedLink: true, removedRcLine: true });
  expect(lstatSync(zshrc()).isSymbolicLink()).toBe(true);
  expect(readFileSync(repo, "utf8")).toBe("alias a=b\nexport Z=1\n");
  expect(readFileSync(profile, "utf8")).toBe("export A=1\n");
  expect(readdirSync(join(repo, "..")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  expect(removeRcLine(profile)).toBe(false);
});

unix.test("the profile line quotes a folder name with special characters", () => {
  const dir = join(home(), 'we"ird $dir');
  addRcLine(zshrc(), dir);
  expect(readFileSync(zshrc(), "utf8")).toBe(`export PATH="$HOME/we\\"ird \\$dir:$PATH" ${RC_MARK}\n`);
  expect(() => addRcLine(join(home(), ".profile"), `${home()}/a\nb`)).toThrow("line break");
});

unix.test("repair rewrites a service unit without Claude Code's folders, before anything else, even when the app set up nothing", async () => {
  let asked = 0;
  const r = await setupRepair({ refreshService: async () => (asked++, "folders") });
  expect(asked).toBe(1);
  expect(r.repaired).toEqual(["added Claude Code's folders to the service's PATH"]);
  expect((await setupRepair({ refreshService: async () => "limit" })).repaired).toEqual(["updated the service file"]);
  expect((await setupRepair({ refreshService: async () => false })).repaired).toEqual([]);
  const failed = await setupRepair({ refreshService: async () => { throw new Error("launchctl bootstrap failed"); } });
  expect(failed.notes).toEqual(["Left the service as it was: launchctl bootstrap failed"]);
});
