import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { checkHookRuns } from "../src/commands/doctor.hook.run.ts";
import { unwrapHook, wrapHook } from "../src/install/hook.command.form.ts";
import { promoteBinary } from "../src/install/live.binary.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const TAIL = ["hook", "pre-tool-use"];
// #!/bin/sh hook stand-ins and the /usr/bin/env + /usr/bin/nice form; the Windows form is in windows.hook.test.ts.
const posix = posixOnly("#!/bin/sh hooks and the /usr/bin/env form");

describe("checkHookRuns", () => {
  let e: ReturnType<typeof hookEnv>;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    e = hookEnv();
    for (const k of ["HOME", "CLAUDE_MANAGER_HOME"]) saved[k] = process.env[k];
    Object.assign(process.env, { HOME: e.home, CLAUDE_MANAGER_HOME: e.app });
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    e.cleanup();
  });
  const check = (h: { command: string; args: string[] }, timeoutMs?: number) => {
    const settingsPath = join(e.root, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "x", hooks: [{ type: "command", ...h }] }] } }));
    return checkHookRuns({ settingsPath }, timeoutMs);
  };
  const script = (body: string) => {
    const path = join(e.root, "hook.sh");
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return { command: path, args: TAIL };
  };
  const SRC = { command: "bun", args: [join(import.meta.dir, "..", "src", "cli.ts"), ...TAIL] };

  test("a working hook runs; its probe records nothing", async () => {
    expect(await check(SRC)).toEqual([{ ok: true, label: "the installed policy hook runs" }]);
    expect(e.auditLines()).toEqual([]);
  });

  posix.test("a hook that exits 1: FAIL", async () => {
    const [c] = await check(script("exit 1"));
    expect(c!.ok).toBe(false);
    expect(c!.label).toContain("hook exits 1, so nothing is recorded or asked");
    expect(c!.label).toEndWith('Fix: run "claude-manager install"');
  });

  posix.test("a missing program, a slow one and an env operand with =: FAIL", async () => {
    expect((await check({ command: join(e.root, "gone"), args: TAIL }))[0]!.label).toContain("can't be started (ENOENT)");
    expect((await check(script("exec sleep 5"), 200))[0]!.label).toContain("was stopped by");
    const bad = join(e.root, "a=b", "claude-manager");
    expect((await check({ command: "/usr/bin/env", args: ["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", bad, ...TAIL] }))[0]!.ok).toBe(false);  });

  test("no policy, or no hook in the file: no line", async () => {
    expect(await checkHookRuns(undefined)).toEqual([]);
    expect(await checkHookRuns({ settingsPath: join(e.root, "none.json") })).toEqual([]);
  });
});

posix.describe("a path with =", () => {
  useTempHome();
  test("wraps through nice and unwraps to the same command; a plain path doesn't", () => {
    const w = wrapHook("/h/a=b/claude-manager", TAIL, "linux");
    expect(w.args).toEqual(["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", "/usr/bin/nice", "-n", "0", "/h/a=b/claude-manager", ...TAIL]);
    expect(unwrapHook(w)).toEqual({ command: "/h/a=b/claude-manager", args: TAIL });
    expect(wrapHook("/h/ab/claude-manager", TAIL, "linux").args).not.toContain("/usr/bin/nice");
  });

  test("without nice it is refused, and promotion refuses before it writes", async () => {
    const real = fs.existsSync;
    const spy = spyOn(fs, "existsSync").mockImplementation((p) => p !== "/usr/bin/nice" && real(p));
    try {
      expect(() => wrapHook("/h/a=b/claude-manager", TAIL, "linux")).toThrow(/its path has a "="/);
      const app = join(process.env.HOME!, "a=b");
      process.env.CLAUDE_MANAGER_HOME = app;
      await expect(promoteBinary("/nonexistent")).rejects.toThrow(/its path has a "="/);
      expect(real(app)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// The real thing: a compiled binary installed under a home with `=` in its path, run by the command install wrote.
describe.skipIf(process.platform === "win32")("installed under a path with =", () => {
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "cm-eq-"));
    await buildBinary(join(dir, "cm"));
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("install, apply, the hook decides with BUN_BE_BUN set, doctor says so, uninstall is clean", () => {
    const home = join(dir, "a=b");
    const claude = join(home, ".claude");
    const app = join(home, ".claude-manager");
    mkdirSync(claude, { recursive: true });
    mkdirSync(join(dir, "stub"));
    writeFileSync(join(dir, "stub", "claude"), '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', { mode: 0o755 });
    copyFileSync(join(dir, "cm"), join(home, "claude-manager"));
    chmodSync(join(home, "claude-manager"), 0o755);
    const env = { PATH: `${join(dir, "stub")}:/usr/bin:/bin`, HOME: home, CLAUDE_CONFIG_DIR: claude, CLAUDE_MANAGER_HOME: app, CM_LOCAL_SIGN: "off" };
    const run = (...args: string[]) => Bun.spawnSync([join(home, "claude-manager"), ...args], { cwd: home, env, timeout: 30_000 });
    const ok = (...args: string[]) => {
      const r = run(...args);
      expect(r.exitCode, `${args.join(" ")}: ${r.stdout.toString()}${r.stderr.toString()}`).toBe(0);
      return r.stdout.toString();
    };
    ok("install", "--no-link");
    ok("policy", "set", "main", "read", "deny");
    const path = join(claude, "settings.json");
    const groups = () => Object.values(JSON.parse(readFileSync(path, "utf8")).hooks).flat() as { hooks: { command: string; args: string[] }[] }[];
    const hooks = groups().flatMap((g) => g.hooks);
    expect(hooks.every((h) => unwrapHook(h).command === join(app, "bin", "claude-manager"))).toBe(true);
    const pre = hooks.find((h) => h.args.at(-1) === "pre-tool-use")!;
    const stdin = Buffer.from(JSON.stringify({ session_id: "s", tool_name: "Read", tool_input: { file_path: "/a" } }));
    const r = Bun.spawnSync([pre.command, ...pre.args], { cwd: home, env: { ...env, BUN_BE_BUN: "1", BUN_OPTIONS: "--preload ./none.ts" }, stdin });
    expect([r.exitCode, JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision]).toEqual([0, "deny"]);
    expect(run("doctor").stdout.toString()).toContain("ok    the installed policy hook runs");
    // The form without nice, as an earlier build wrote it: doctor fails.
    writeFileSync(path, readFileSync(path, "utf8").replace(/"\/usr\/bin\/nice",\s*"-n",\s*"0",\s*/g, ""));
    const bad = run("doctor");
    expect(bad.exitCode).toBe(1);
    expect(bad.stdout.toString()).toContain("so nothing is recorded or asked");
    ok("install", "--no-link");
    expect(run("doctor").stdout.toString()).toContain("the installed policy hook runs");
    ok("uninstall");
    expect(existsSync(path)).toBe(false);
  }, 60_000);
});
