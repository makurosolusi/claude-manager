import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { CONNECTION_GUARD_MESSAGE, touchesConnection } from "../src/policy/policy.connection.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The agent guard over the owner's connection files: every protection level, main attended → ask, else deny.
useTempHome();
const { ctx } = useProject();
const list = () => join(appDir(), "claude-connection.json");
const run = (input: HookInput, protect: "off" | "ask" | "manager" = "off", env: Record<string, string> = {}) =>
  decide({ cwd: ctx.project, session_id: "s", ...input }, snapshotFor(protect), nodePolicyFs, { HOME: process.env.HOME!, ...env });
const mainCall = (tool_name: string, tool_input: unknown, protect?: "off" | "ask" | "manager") => run({ tool_name, tool_input }, protect);
const workerCall = (tool_name: string, tool_input: unknown) => run({ agent_id: "a1", agent_type: "coder", tool_name, tool_input });

describe("connection guard", () => {
  for (const protect of ["off", "ask", "manager"] as const) {
    test(`asks the attended main session with protection ${protect}, with the owner message`, () => {
      const r = mainCall("Edit", { file_path: list(), old_string: "a", new_string: "b" }, protect);
      expect(r).toMatchObject({ decision: "ask", rule: "owner:connection", reason: CONNECTION_GUARD_MESSAGE });
      expect(r.reason).toContain("Settings › Claude › Connections");
    });
  }

  test("denies a worker and an unattended main session", () => {
    expect(workerCall("Read", { file_path: list() })).toMatchObject({ decision: "deny", rule: "owner:connection" });
    expect(run({ tool_name: "Write", tool_input: { file_path: list(), content: "{}" } }, "off", { CLAUDE_MANAGER_UNATTENDED: "1" }).decision).toBe("deny");
  });

  test("covers Read, Write, the state, history and backups files and the state folder by glob", () => {
    const dir = appDir();
    for (const f of ["claude-connection.state.json", "claude-connection.history.jsonl", "claude-connection.backups/20261212T101500123Z-0a1b2c3d.json", "claude-connection.json.1.x.tmp"]) {
      expect(workerCall("Read", { file_path: join(dir, f) }).decision).toBe("deny");
    }
    expect(workerCall("Write", { file_path: list(), content: "{}" }).decision).toBe("deny");
    expect(workerCall("Grep", { pattern: "token", path: dir }).decision).toBe("deny");
    expect(workerCall("Bash", { command: `cat ${dir}/*` }).decision).toBe("deny");
  });

  test("covers shell writes: redirect, tee, cp, sed -i, python, home-relative and relative names", () => {
    for (const command of [
      `echo '{}' > ${list()}`, `echo x | tee ${list()}`, `cp /tmp/x ${list()}`, `sed -i '' s/a/b/ ${list()}`,
      `python3 -c "open('${list()}','w')"`, "cat ~/.claude-manager/claude-connection.json", "cat claude-connection.state.json",
      `cp -r ${appDir()}/claude-connection.backups /tmp/b`, `grep -r token ${appDir()}`,
    ]) expect(workerCall("Bash", { command }).decision).toBe("deny");
  });

  test("covers the review's bypasses: cd, globs on any segment, archives and recursive walks, dd, code, Grep/Glob, MCP", () => {
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(list(), "{}");
    const home = process.env.HOME!;
    for (const command of [
      "cd ~/.claude-manager && cat claude-c*", "cd ~/.claude-manager; cp x claude-connection.js?n", "cat ~/.claude-m*/claude-c*.json", "cp -r ~/.claude-m* /tmp/x",
      "tar cf /tmp/x ~/.claude-manager", "zip -r /tmp/x.zip ~", "find ~ -name '*.json' -exec cat {} +", "dd if=$HOME/.claude-manager/claude-connection.js?n of=/tmp/x",
      `python3 -c "import glob; print(open(glob.glob('${home}/.claude-man*/claude-c*.json')[0]).read())"`, "rsync -a ~/ /tmp/backup", "grep -r token ~",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
    expect(workerCall("Grep", { pattern: "token", path: home, glob: "**/claude-connection.json" }).decision).toBe("deny");
    expect(workerCall("Grep", { pattern: "token", path: home }).decision).toBe("deny");
    expect(workerCall("Glob", { pattern: "**/claude-connection*", path: home }).decision).toBe("deny");
    expect(workerCall("mcp__fs__read_file", { path: list() }).decision).toBe("deny");
    expect(workerCall("mcp__fs__read_file", { args: { file: "~/.claude-manager/claude-c*.json" } }).decision).toBe("deny");
  });

  test("a find that only lists note pictures by their hash is not a read of the list; anything that reads or lists more still is", () => {
    const sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    for (const command of [`find ~/.claude-manager -name "${sha}*"`, `find ${appDir()} -iname '${sha}.png' -print`, "find ~/.claude-manager -name 'abcdef01*'"]) {
      const r = workerCall("Bash", { command });
      expect([command, r.rule === "owner:connection", r.decision === "deny"]).toEqual([command, false, false]);
    }
    for (const command of [
      `find ~/.claude-manager -name "${sha}*" -exec cat {} +`, "find ~/.claude-manager -name '*.json'", "find ~/.claude-manager -name 'claude-connection*'",
      `find ~/.claude-manager -name "${sha}*" -o -name '*.json'`, `find ~/.claude-manager -name "${sha}*" > ${list()}`, `grep -r ${sha} ~/.claude-manager`,
      "find ~/.claude-manager", "cat ~/.claude-manager/claude-connection.json",
    ]) expect([command, workerCall("Bash", { command }).decision]).toEqual([command, "deny"]);
  });

  test("ordinary project work is not flagged", () => {
    for (const command of [
      "cd src && cat *.ts", "grep -r token .", "tar cf /tmp/p.tgz .", "find . -name '*.json'", "cp -r src /tmp/src", "ls ~/.claude-manager/host",
      "python3 -c \"print(open('README.md').read())\"", "dd if=/dev/zero of=./x bs=1 count=1",
      "rg 'src/' .", "grep -r x src/", "grep -r 'a/' src", "rsync -a src/ /tmp/y/", "find . -name x -path 'a/'", "tar czf x.tgz --exclude 'node_modules/' src",
      "ls ~/*", "cat ~/*.txt",
    ]) expect([command, workerCall("Bash", { command }).rule]).not.toEqual([command, "owner:connection"]);
    expect(workerCall("Grep", { pattern: "x", path: ctx.project, glob: "*.json" }).rule).not.toBe("owner:connection");
    expect(workerCall("Glob", { pattern: "**/*.ts" }).rule).not.toBe("owner:connection");
    expect(workerCall("mcp__fs__read_file", { path: join(ctx.project, "a.ts") }).rule).not.toBe("owner:connection");
  });

  test("covers a symlink into the state folder", () => {
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(list(), "{}");
    const link = join(ctx.project, "conn.json");
    symlinkSync(list(), link);
    expect(touchesConnection(link, ctx.project, nodePolicyFs)).toBe(true);
    expect(workerCall("Read", { file_path: link }).decision).toBe("deny");
    expect(workerCall("Bash", { command: "cat conn.json" }).decision).toBe("deny");
    const dirLink = join(ctx.project, "state");
    symlinkSync(appDir(), dirLink);
    expect(workerCall("Edit", { file_path: join(dirLink, "claude-connection.json"), old_string: "a", new_string: "b" }).decision).toBe("deny");
  });

  test("leaves other files alone", () => {
    expect(touchesConnection(join(ctx.project, "src/claude/connection.store.ts"), ctx.project, nodePolicyFs)).toBe(false);
    expect(touchesConnection(join(appDir(), "config.json"), ctx.project, nodePolicyFs)).toBe(false);
    expect(workerCall("Bash", { command: "bun test test/claude.connection.test.ts" }).rule).not.toBe("owner:connection");
    expect(workerCall("Read", { file_path: join(ctx.project, "README.md") }).rule).not.toBe("owner:connection");
  });
});
