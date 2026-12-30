import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixOnly } from "./test.platform.ts";

// The setup that install.sh runs after the download: PATH, `claude-manager install`, the user service. The script is
// sourced without its last line (`main`), so the functions run against a temp HOME and stubbed launchctl/systemctl.
const unix = posixOnly("install.sh is the Unix installer; Windows uses install.ps1");

let dir: string;
let lib: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-install-setup-"));
  lib = join(dir, "install.lib.sh");
  writeFileSync(lib, readFileSync("install.sh", "utf8").replace(/^main "\$@"$/m, ""));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "stubs"));
  // test-only stand-in for a release without `setup ready`: logs every call but the two questions (-v, `setup --help`), fails the one command line named in CM_FAIL
  writeFileSync(join(dir, "bin", "claude-manager"), '#!/bin/sh\ncase "$*" in -v) echo 1.2.3 ;; "setup --help") ;; *) echo "$*" >> "$CM_LOG"; [ "$*" != "$CM_FAIL" ] || exit 1 ;; esac\n', { mode: 0o755 });
  for (const name of ["launchctl", "systemctl"]) writeFileSync(join(dir, "stubs", name), '#!/bin/sh\nexit "${STUB_RC:-0}"\n', { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function setup(opts: { os?: string; shell?: string; env?: Record<string, string>; noService?: boolean; onPath?: boolean } = {}) {
  const bin = join(dir, "bin");
  const script = `. "${lib}"; setup_ui; QUIET=0; NO_SERVICE=${opts.noService ? 1 : 0}; INSTALL_DIR="${bin}"; dest="${bin}/claude-manager"; os=${opts.os ?? "linux"}; old_version=""; setup_after`;
  const p = Bun.spawn(["sh", "-c", script], {
    env: { PATH: `${join(dir, "stubs")}:${process.env.PATH ?? ""}${opts.onPath ? `:${bin}` : ""}`, HOME: dir, SHELL: opts.shell ?? "/bin/zsh", CM_LOG: join(dir, "calls.log"), NO_COLOR: "1", ...opts.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const log = join(dir, "calls.log");
  return { out, err, code, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}
const read = (name: string) => readFileSync(join(dir, name), "utf8");

unix.describe("install.sh setup of a release without `setup ready`", () => {
  for (const os of ["linux", "darwin"]) {
    test(`${os}: runs install, then the user service, and says so`, async () => {
      const r = await setup({ os });
      expect(r.code).toBe(0);
      expect(r.calls).toEqual(["install", "service install"]);
      expect(r.out.indexOf("claude-manager install")).toBeLessThan(r.out.indexOf("user service"));
    });
  }

  test("PATH goes into the shell's file once, however often it runs", async () => {
    await setup({ shell: "/bin/zsh" });
    const again = await setup({ shell: "/bin/zsh" });
    const text = read(".zshenv");
    expect(text.split("# claude-manager PATH (install.sh)").length - 1).toBe(1);
    expect(text).toContain(`export PATH="${join(dir, "bin")}:$PATH"`);
    expect(again.out).toContain("already added");
  });

  test("the block that `install` wrote (ssh.path.ts) counts: nothing is added next to it", async () => {
    writeFileSync(join(dir, ".zshenv"), "# >>> claude-manager PATH >>>\nexport X=1\n# <<< claude-manager PATH <<<\n");
    await setup({ shell: "/bin/zsh" });
    expect(read(".zshenv")).not.toContain("install.sh");
  });

  test("fish, bash on macOS and other shells each get their own file; a folder already on PATH gets none", async () => {
    await setup({ shell: "/usr/bin/fish" });
    expect(read(".config/fish/conf.d/claude-manager.fish")).toContain(`fish_add_path ${join(dir, "bin")}`);
    await setup({ shell: "/bin/bash", os: "darwin" });
    expect(read(".bash_profile")).toContain("export PATH=");
    await setup({ shell: "/bin/ksh" });
    expect(read(".profile")).toContain("export PATH=");
    rmSync(join(dir, ".zshenv"), { force: true });
    await setup({ shell: "/bin/zsh", onPath: true });
    expect(existsSync(join(dir, ".zshenv"))).toBe(false);
  });

  test("--no-service and CLAUDE_MANAGER_NO_SERVICE skip the service and say why", async () => {
    const r = await setup({ noService: true });
    expect(r.calls).toEqual(["install"]);
    expect(r.out).toContain("service: skipped (--no-service or CLAUDE_MANAGER_NO_SERVICE)");
  });

  for (const os of ["linux", "darwin"]) {
    test(`${os}: no user service manager session skips the service without failing`, async () => {
      const r = await setup({ os, env: { STUB_RC: "1" } });
      expect(r.code).toBe(0);
      expect(r.calls).toEqual(["install"]);
      expect(r.out).toContain("service: skipped");
      expect(r.out).toContain("service install");
      expect(r.err).not.toContain("service was not installed");
    });
  }

  test("a failing install prints its one-line fix and the PATH and service steps still run", async () => {
    const r = await setup({ env: { CM_FAIL: "install" } });
    expect(r.code).toBe(0);
    expect(r.err).toContain("claude-manager install failed");
    expect(r.err).toContain(`Fix: run: ${join(dir, "bin")}/claude-manager install`);
    expect(r.calls).toEqual(["install", "service install"]);
    expect(read(".zshenv")).toContain("install.sh");
  });

  test("a failing service install prints its one-line fix and does not fail the install", async () => {
    const r = await setup({ env: { CM_FAIL: "service install" } });
    expect(r.code).toBe(0);
    expect(r.err).toContain("the service was not installed. Fix: run:");
    expect(r.err).toContain("--no-service");
  });

  test("an unwritable profile is a warning with the line to add, not a failure", async () => {
    mkdirSync(join(dir, ".zshenv")); // a directory where the file should be
    const r = await setup({ shell: "/bin/zsh" });
    expect(r.code).toBe(0);
    expect(r.err).toContain("could not edit");
    expect(r.err).toContain("export PATH=");
    expect(r.calls).toEqual(["install", "service install"]);
  });
});
