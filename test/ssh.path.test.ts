import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sshPathCheck } from "../src/commands/doctor.path.ts";
import { addSshPath, removeSshPath, SSH_BLOCK_END, SSH_BLOCK_START, sshFindsCli, sshReaches } from "../src/install/ssh.path.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const unix = posixOnly("POSIX shell startup files");
const dir = () => join(ctx.home, ".local", "bin");
const zshenv = () => join(ctx.home, ".zshenv");
const bashrc = () => join(ctx.home, ".bashrc");

/** A claude-manager stand-in the probe shells can find once the block is in place. */
function stand(): void {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), "claude-manager"), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
}

unix.test("zsh: adds the block once to a new ~/.zshenv, and the clean-env shell then resolves the command", () => {
  stand();
  expect(sshFindsCli("zsh")).toBe("missing");
  expect(addSshPath(dir(), { shell: "/bin/zsh" })).toContain(zshenv());
  expect(addSshPath(dir(), { shell: "/bin/zsh" })).toBeNull(); // idempotent
  const text = readFileSync(zshenv(), "utf8");
  expect(text).toBe(`${SSH_BLOCK_START}\ncase ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac\n${SSH_BLOCK_END}\n`);
  expect(sshReaches(dir(), "zsh")).toBe(true);
  expect(sshFindsCli("zsh")).toBe("found");
});

unix.test("bash on Linux: the block goes above an early-return guard (and an ssh-like bash finds the command off macOS)", () => {
  stand();
  const guard = '[ -z "$PS1" ] && return\nalias ll="ls -l"';
  writeFileSync(bashrc(), guard); // no trailing newline on purpose
  expect(addSshPath(dir(), { shell: "/bin/bash", platform: "linux" })).toContain(bashrc());
  expect(readFileSync(bashrc(), "utf8").startsWith(SSH_BLOCK_START)).toBe(true);
  if (process.platform !== "darwin") expect(sshFindsCli("bash")).toBe("found");
  expect(removeSshPath()).toEqual([`Removed the claude-manager PATH block from ${bashrc()}`]);
  expect(readFileSync(bashrc(), "utf8")).toBe(guard); // byte-identical
});

unix.test("uninstall leaves other content byte-identical and deletes a file the block alone filled", () => {
  const mine = "export FOO=1\r\n# café\nexport BAR=2";
  writeFileSync(zshenv(), mine);
  addSshPath(dir(), { shell: "zsh" });
  expect(removeSshPath()).toHaveLength(1);
  expect(readFileSync(zshenv(), "utf8")).toBe(mine);
  rmSync(zshenv());
  addSshPath(dir(), { shell: "zsh" });
  expect(removeSshPath()).toHaveLength(1);
  expect(existsSync(zshenv())).toBe(false);
  expect(removeSshPath()).toEqual([]); // nothing left to remove
});

unix.test("skips when the dir is already on the ssh PATH, and for shells it does not know", () => {
  writeFileSync(zshenv(), `export PATH="${dir()}:$PATH"\n`);
  expect(addSshPath(dir(), { shell: "zsh" })).toBeNull();
  expect(readFileSync(zshenv(), "utf8")).not.toContain(SSH_BLOCK_START);
  expect(addSshPath(dir(), { shell: "/usr/bin/fish" })).toBeNull();
  expect(addSshPath(dir(), { shell: "zsh", platform: "win32" })).toBeNull();
});

unix.test("doctor: warn before the block, ok after; silent when not linked", () => {
  stand();
  expect(sshPathCheck(false, "/bin/zsh")).toEqual([]);
  const warn = sshPathCheck(true, "/bin/zsh");
  expect(warn[0]?.ok).toBe("warn");
  expect(warn[0]?.label).toContain("claude-manager install");
  addSshPath(dir(), { shell: "zsh" });
  expect(sshPathCheck(true, "/bin/zsh")).toEqual([{ ok: true, label: "PATH for SSH commands: zsh finds claude-manager" }]);
  expect(sshPathCheck(true, "/usr/bin/fish")).toEqual([]);
});

unix.test("a block for another dir is replaced, not duplicated; nested shells do not grow PATH", () => {
  addSshPath("/old/bin", { shell: "zsh" });
  expect(addSshPath(dir(), { shell: "zsh" })).toContain(zshenv());
  const text = readFileSync(zshenv(), "utf8");
  expect(text.split(SSH_BLOCK_START).length).toBe(2);
  expect(text).not.toContain("/old/bin");
  const once = Bun.spawnSync(["zsh", "-c", "source $HOME/.zshenv; source $HOME/.zshenv; printf %s \"$PATH\""], { env: { HOME: ctx.home, PATH: "/usr/bin:/bin" } }).stdout.toString();
  expect(once.split(dir()).length).toBe(2);
});

unix.test("an unwritable dotfile is a warning, never a throw (install and uninstall go on)", () => {
  mkdirSync(zshenv()); // a directory where the file should be: read and write both fail
  const add = addSshPath(dir(), { shell: "zsh" });
  expect(add).toStartWith(`Warning: could not edit ${zshenv()}`);
  expect(removeSshPath()[0]).toStartWith(`Warning: could not edit ${zshenv()}`);
});

unix.test("macOS with a bash login shell: the block goes to ~/.zshenv, never ~/.bashrc", () => {
  expect(addSshPath(dir(), { shell: "/bin/bash", platform: "darwin" })).toContain(zshenv());
  expect(existsSync(bashrc())).toBe(false);
});

unix.test("doctor on macOS bash: always a warn naming chsh, never a false ok, even with the command findable", () => {
  stand();
  addSshPath(dir(), { shell: "zsh" });
  const [c] = sshPathCheck(true, "/bin/bash", "darwin");
  expect(c?.ok).toBe("warn");
  expect(c?.label).toContain("chsh -s /bin/zsh");
  if (process.platform === "darwin") expect(sshFindsCli("bash")).toBe("failed"); // the probe no longer claims bash sources ~/.bashrc
});
