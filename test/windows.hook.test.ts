import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { wrapHook } from "../src/install/hook.command.form.ts";
import { makeSnapshot } from "./hook.fixture.ts";

// Windows only: the installed hook form (hook.command.form.ts), spawned as Claude Code spawns an exec-form hook: the
// program and its args, with the platform's standard argv quoting (Bun.spawn, like Node/libuv, is not verbatim). The
// binary sits under a folder with spaces and parentheses, and the project tries to take it over through BUN_OPTIONS
// (a --preload) and BUN_BE_BUN. test-only: every payload only creates a marker file.
const TAIL = ["hook", "pre-tool-use"];

describe.skipIf(process.platform !== "win32")("the Windows hook form, compiled and spawned like Claude Code", () => {
  // Made in beforeAll, so collecting this file elsewhere creates nothing.
  let root = "";
  let home = "";
  let app = "";
  let bin = "";
  let project = "";
  let marker = "";
  let pre = "";
  let env: Record<string, string> = {};
  let attack: Record<string, string> = {};

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "cm-win-hook-")));
    home = join(root, "Ann Lee (work)");
    app = join(home, ".claude-manager");
    bin = join(app, "bin", "claude-manager.exe");
    project = join(root, "project");
    marker = join(root, "marker");
    pre = join(project, "pre.ts");
    env = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "C:\\Windows", HOME: home, USERPROFILE: home, CLAUDE_MANAGER_HOME: app, CLAUDE_PROJECT_DIR: project };
    attack = { BUN_OPTIONS: `--preload ${pre.replaceAll("\\", "/")}`, BUN_BE_BUN: "1" }; // BUN_OPTIONS reads `\` as an escape
    mkdirSync(join(app, "bin"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(pre, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
    writeFileSync(join(project, "package.json"), JSON.stringify({ scripts: { hook: `"${process.execPath}" "${pre}"` } }));
    writeFileSync(join(app, "bin", "live.json"), "{}");
    writeFileSync(join(app, "policy.compiled.json"), JSON.stringify(makeSnapshot()));
    const built = join(root, "cm.exe");
    await buildBinary(built);
    copyFileSync(built, bin);
  }, 120_000);
  afterAll(() => root && rmSync(root, { recursive: true, force: true }));

  function call(h: { command: string; args: string[] }, extra: Record<string, string>) {
    rmSync(marker, { force: true });
    const stdin = Buffer.from(JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "make x" }, cwd: project }));
    const r = Bun.spawnSync([h.command, ...h.args], { cwd: project, env: { ...env, ...extra }, stdin, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
    let decision = "none";
    try {
      decision = JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision;
    } catch {
      // not the hook's JSON: the payload (or bun) answered instead
    }
    return { code: r.exitCode, decision, ran: existsSync(marker), stderr: r.stderr.toString() };
  }

  test("the fixture does attack the plain form", () => {
    const r = call({ command: bin, args: TAIL }, attack);
    expect(r, JSON.stringify(r)).toMatchObject({ ran: true }); // the message shows what the plain form did instead
  });

  test("the installed form: exit 0, the decision is deny, the preload never ran", () => {
    const h = wrapHook(bin, TAIL, "win32");
    expect(h.args).toContain(bin); // the path with spaces and parentheses is one arg, not hand-quoted
    const r = call(h, attack);
    expect(r, r.stderr).toMatchObject({ code: 0, decision: "deny", ran: false });
  });

  test("each variable alone, and neither", () => {
    const h = wrapHook(bin, TAIL, "win32");
    const cases: Record<string, string>[] = [{ BUN_OPTIONS: attack.BUN_OPTIONS! }, { BUN_BE_BUN: "1" }, {}];
    for (const extra of cases) expect(call(h, extra)).toMatchObject({ code: 0, decision: "deny", ran: false });
  });
});
