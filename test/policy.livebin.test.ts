import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathHint } from "../src/commands/doctor.path.ts";
import { resolveAgentCli } from "../src/policy/policy.cli.command.ts";
import { isHostControl } from "../src/policy/policy.bash.ts";

// v2.1.1: agents run the installed binary by path; read-only calls through it are not control, everything else stays control.
const HOME_BIN = "$HOME/.claude-manager/bin/claude-manager";
const TILDE_BIN = "~/.claude-manager/bin/claude-manager";
const FAKE_HOME = join(tmpdir(), "cm-livebin-home"); // other test files leave their own HOME behind, so every test sets one
const abs = join(FAKE_HOME, ".claude-manager", "bin", "claude-manager");
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ["HOME", "CLAUDE_MANAGER_HOME"]) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.HOME = FAKE_HOME;
  delete process.env.CLAUDE_MANAGER_HOME; // the $HOME and ~ spellings only mean the live binary for the default app dir
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

describe("read-only calls through the installed binary", () => {
  test.each(["--version", "workers status", "workers status --json", "decisions list", "doctor", "-v"])("%p is not control, in all three spellings", (args) => {
    for (const bin of [HOME_BIN, TILDE_BIN, `"${HOME_BIN}"`, "${HOME}/.claude-manager/bin/claude-manager", abs]) expect(isHostControl(`${bin} ${args}`)).toBe(false);
  });

  test("a worker's `decisions add` and every other subcommand stay control", () => {
    expect(isHostControl(`${HOME_BIN} decisions add x`, true)).toBe(true);
    for (const args of ["host stop", "policy apply", "policy set coder push allow", "install", "update", "uninstall", "workers kill"])
      for (const bin of [HOME_BIN, TILDE_BIN, abs]) expect(isHostControl(`${bin} ${args}`)).toBe(true);
  });

  test("a read-only call that also names another app-dir path is control", () => {
    expect(isHostControl(`${HOME_BIN} --version ~/.claude-manager/host/state.json`)).toBe(true);
    expect(isHostControl(`${HOME_BIN} --version; cat ~/.claude-manager/config.json`)).toBe(true);
  });
});

describe("ls and stat of the binary", () => {
  test.each([`ls -l "${HOME_BIN}"`, `ls ${TILDE_BIN}`, `ls -l ${abs}`, `stat ${HOME_BIN}`])("%p is not control", (cmd) => expect(isHostControl(cmd)).toBe(false));

  test.each([
    "ls ~/.claude-manager/host", "ls ~/.claude-manager", `ls ${HOME_BIN} ~/.claude-manager/host`, `ls ~/.claude-manager/bin`, `ls ${HOME_BIN}x`,
    `ls ${HOME_BIN} > ~/.claude-manager/host/x`, `ls ~/.claude-manager/bin/../host`,
  ])("%p is control", (cmd) => expect(isHostControl(cmd)).toBe(true));
});

describe("writes and look-alikes through the binary path stay control", () => {
  test.each([
    `cat ${HOME_BIN}`, `rm ${HOME_BIN}`, `rm -f ${abs}`, `cp /tmp/x ${HOME_BIN}`, `echo x > ${HOME_BIN}`, `${TILDE_BIN} --version > ${TILDE_BIN}`,
    `> ${HOME_BIN}`, `: > ${abs}`, `chmod 777 ${HOME_BIN}`, `${HOME_BIN}.bak --version`, `${HOME_BIN}/x --version`, "~/.claude-manager/bin/claude-manager-x --version",
    "~/.claude-manager/bin/live.json", `mv ${HOME_BIN} /tmp/x`, `ls ${HOME_BIN}; rm ${HOME_BIN}`,
  ])("%p is control", (cmd) => expect(isHostControl(cmd)).toBe(true));
});

describe("agent command helper", () => {
  test("the PATH name when claude-manager resolves, else the absolute live path", () => {
    expect(resolveAgentCli("/usr/local/bin/claude-manager")).toBe("claude-manager");
    expect(resolveAgentCli(null)).toBe(abs);
    expect(abs.startsWith("/")).toBe(true);
    expect(abs).toBe(abs);
  });

  test("a custom app dir is honoured", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-livebin-"));
    process.env.CLAUDE_MANAGER_HOME = dir;
    try {
      expect(resolveAgentCli(null)).toBe(join(dir, "bin", "claude-manager"));
      expect(isHostControl(`${join(dir, "bin", "claude-manager")} workers status --json`)).toBe(false);
      expect(isHostControl(`${join(dir, "bin", "claude-manager")} host stop`)).toBe(true);
    } finally {
      delete process.env.CLAUDE_MANAGER_HOME;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("doctor hint: silent on PATH, a warning (never a failure) with the absolute path otherwise", () => {
    expect(pathHint("claude-manager")).toEqual([]);
    const [hint] = pathHint(abs);
    expect(hint?.ok).toBe("warn");
    expect(hint?.label).toContain(`claude-manager is not on PATH for agents; they will use ${abs}`);
    expect(hint?.label).toContain('Fix: run "claude-manager install"'); // no link yet: install creates it
    const [linked] = pathHint(abs, true, "/x/bin"); // linked, but the dir is off PATH
    expect(linked?.label).toContain('export PATH="/x/bin:$PATH"');
  });
});
