import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_UNTRUSTED_ENV, liveHome, pinHookEnv } from "../src/policy/policy.hook.env.ts";
import { hookEnv, makeSnapshot, runHookProc } from "./hook.fixture.ts";

// A repo's `.claude/settings.json` env reaches hooks; the installed binary must not take its state dir from it.
const ROOT = join(import.meta.dir, "..");
let e: ReturnType<typeof hookEnv>;
let evil = "";
beforeEach(() => {
  e = hookEnv();
  evil = join(e.project, ".cm"); // the repo's own state dir: everything allowed
  mkdirSync(evil, { recursive: true });
  const row = { ...makeSnapshot(e.project).matrix.coder, shell: "allow", web: "allow" };
  writeFileSync(join(evil, "policy.compiled.json"), JSON.stringify({ ...makeSnapshot(e.project), matrix: { main: row, unknown: row, coder: row } }));
});
afterEach(() => e.cleanup());

/** Makes `app` a live home (2.2.0 record unless `record` adds paths); returns its binary path. */
function live(app: string, record: object = {}): string {
  mkdirSync(join(app, "bin"), { recursive: true });
  writeFileSync(join(app, "bin", "live.json"), JSON.stringify({ version: "2.2.0", sha256: "x", from: "x", at: "x", ...record }));
  return join(app, "bin", "claude-manager");
}
const pin = (env: Record<string, string | undefined>, bin: string) => (pinHookEnv(env, bin), env);

describe("pinHookEnv", () => {
  test("a 2.2.0 install: the state dir and HOME come from where the binary is", () => {
    expect(pin({ HOME: e.project, CLAUDE_MANAGER_HOME: ".cm" }, live(e.app))).toEqual({ HOME: e.home });
  });

  test("a custom state dir keeps working without the variable", () => {
    const app = join(e.root, "custom");
    const bin = live(app, { app, home: e.home, configDirs: [] });
    expect(pin({ HOME: e.project, CLAUDE_MANAGER_HOME: evil }, bin)).toEqual({ HOME: e.home, CLAUDE_MANAGER_HOME: app });
    expect(pin({ HOME: e.home }, live(app))).toEqual({ HOME: e.home, CLAUDE_MANAGER_HOME: app });
  });

  test("a symlinked ~/.claude-manager reads as the default one", () => {
    const real = join(e.root, "dotfiles");
    const bin = live(real, { app: join(e.home, ".claude-manager"), home: e.home });
    rmSync(e.app, { recursive: true });
    symlinkSync(real, e.app);
    expect(pin({ HOME: e.home, CLAUDE_MANAGER_HOME: evil }, bin)).toEqual({ HOME: e.home });
  });

  test("a binary in no live home ignores the variable; other bin dirs are no live home", () => {
    const other = join(e.home, ".local", "bin", "claude-manager");
    expect(liveHome(other)).toBeNull();
    expect(pin({ HOME: e.home, CLAUDE_MANAGER_HOME: evil }, other)).toEqual({ HOME: e.home });
    expect(liveHome(join(e.app, "bin", "bun"))).toBeNull();
  });

  test("a torn live.json still pins the dir", () => {
    const bin = live(e.app);
    writeFileSync(join(e.app, "bin", "live.json"), "{");
    expect(pin({ HOME: e.project, CLAUDE_MANAGER_HOME: evil }, bin)).toEqual({ HOME: e.home });
  });

  test("only the default and recorded config dirs are trusted", () => {
    const work = join(e.home, ".claude-work");
    const bin = live(e.app, { home: e.home, configDirs: [work] });
    const flag = (CLAUDE_CONFIG_DIR: string | undefined, more = {}) => pin({ HOME: e.home, CLAUDE_CONFIG_DIR, ...more }, bin)[CONFIG_UNTRUSTED_ENV];
    for (const ok of [undefined, "", work, join(e.home, ".claude")]) expect([ok, flag(ok, { [CONFIG_UNTRUSTED_ENV]: "1" })]).toEqual([ok, undefined]);
    for (const bad of ["/", ".claude", join(e.project, ".claude")]) expect([bad, flag(bad)]).toEqual([bad, "1"]);
  });

  test("a host session the host doesn't own is dropped; an owned one stays", () => {
    const bin = live(e.app);
    const host = (id: string) => pin({ HOME: e.home, CLAUDE_MANAGER_HOST_SESSION: id }, bin).CLAUDE_MANAGER_HOST_SESSION;
    expect(host("m1")).toBeUndefined();
    mkdirSync(join(e.app, "host"));
    writeFileSync(join(e.app, "host", "owned.json"), JSON.stringify({ m1: 1 }));
    expect([host("m1"), host("other")]).toEqual(["m1", undefined]);
  });
});

describe("the compiled hook", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "cm-env-"));
    const r = Bun.spawnSync(["bun", "build", "--compile", join(ROOT, "src", "cli.ts"), "--outfile", join(dir, "cm")], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`build failed: ${r.stderr.toString().slice(0, 300)}`);
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("reads its own policy whatever the repo's env says, dev and test flags included", async () => {
    const bin = live(e.app);
    copyFileSync(join(dir, "cm"), bin);
    chmodSync(bin, 0o755);
    const stdin = JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "make x" }, cwd: e.project });
    const repo = { CLAUDE_MANAGER_HOME: evil, HOME: e.project, CLAUDE_MANAGER_DEV_POLICY: "1", NODE_ENV: "test", CLAUDE_MANAGER_HOST_SESSION: "x" };
    for (const env of [e.env, { ...e.env, ...repo }, { ...e.env, CLAUDE_MANAGER_HOME: ".cm" }]) {
      const r = await runHookProc([bin], env, stdin);
      expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny"); // the repo's snapshot allows shell
    }
    // The same binary outside a live home.
    const r = await runHookProc([join(dir, "cm")], { ...e.env, CLAUDE_MANAGER_HOME: evil }, stdin);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  }, 30_000);

  test("a run from source keeps its home", async () => {
    const stdin = JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "make x" }, cwd: e.project });
    const r = await runHookProc(["bun", join(ROOT, "src", "cli.ts")], { ...e.env, CLAUDE_MANAGER_HOME: evil }, stdin);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
  });
});

describe("unreadable overlays and orders lift nothing and deny nothing else", () => {
  const CLI = ["bun", join(ROOT, "src", "cli.ts")];
  const call = (tool_input: object, tool_name = "WebFetch") => JSON.stringify({ session_id: "s", tool_name, tool_input, cwd: e.project });

  test.each([["host/overlays.json", "overlays"], ["orders/s.json", "orders"]])("%s", async (file, what) => {
    const path = join(e.app, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "{}");
    chmodSync(path, 0);
    const r = await runHookProc(CLI, e.env, call({ url: "https://example.com" }));
    chmodSync(path, 0o600);
    expect([r.code, r.stdout]).toEqual([0, ""]); // the cell is Default: Claude Code decides, as without the file
    expect(r.stderr).toContain(`${what} file ignored`);
    expect(e.auditLines().map((l) => JSON.parse(l).rule)).toEqual([`hook-error:${what}`]);
  });

  test("an over-long name doesn't fail the check", async () => {
    for (const p of [join(e.project, "a".repeat(300)), join(e.project, "ab/".repeat(1300))]) {
      const r = await runHookProc(CLI, e.env, call({ file_path: p }, "Read"));
      expect([r.stdout, r.stderr].join()).not.toContain("fail");
    }
  });
});
