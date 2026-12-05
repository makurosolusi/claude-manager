import { afterAll, beforeAll, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { buildBinary } from "../scripts/build.ts";
import { HOOK_ARGS } from "../src/policy/policy.hook.ts";
import { unwrapHook } from "../src/install/hook.command.form.ts";
import { signalGroup } from "../src/machine/process.group.ts";
import { isWin, winOnly } from "./test.platform.ts";

// Windows CI smoke test of the compiled exe (`bun run build bun-windows-<arch> --out dist/qa/claude-manager.exe`, built
// before `bun test`; built here when missing) in a throwaway USERPROFILE/HOME with a stub claude.exe: never the runner's
// real profile, PATH entry (--no-link) or port 5757.
const EXE = resolve(import.meta.dir, "..", "dist", "qa", `claude-manager${isWin ? ".exe" : ""}`);
const STUB_VERSION = "2.1.332 (Claude Code)"; // test-only
const win = winOnly("runs the compiled Windows exe");

win.describe("compiled exe smoke (Windows)", () => {
  let root = "";
  let home = "";
  let env: Record<string, string> = {};
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([EXE, ...args], { env, cwd: home, stdin: "ignore", timeout: 60_000 });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };

  beforeAll(async () => {
    if (!existsSync(EXE)) await buildBinary(EXE);
    root = realpathSync(mkdtempSync(join(tmpdir(), "cm-win-smoke-")));
    home = join(root, "h"); // short: the host socket path has a ~100 byte limit
    const stubDir = join(root, "stub");
    mkdirSync(home);
    mkdirSync(stubDir);
    const stubSrc = join(root, "claude.stub.ts");
    writeFileSync(stubSrc, `console.log(${JSON.stringify(STUB_VERSION)});\n`);
    const stub = await Bun.build({ entrypoints: [stubSrc], compile: { outfile: join(stubDir, `claude${isWin ? ".exe" : ""}`) } });
    if (!stub.success) throw new AggregateError(stub.logs, "building the stub claude.exe failed");
    env = {
      ...(process.env as Record<string, string>),
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CLAUDE_MANAGER_HOME: join(home, ".claude-manager"),
      PATH: `${stubDir}${isWin ? ";" : ":"}${process.env.PATH ?? ""}`,
    };
  }, 180_000);

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); // a just-killed process may hold a file briefly
  });

  win.test("--version and doctor", () => {
    expect(run("--version").out.trim()).toBe(pkg.version);
    const doctor = run("doctor");
    expect(doctor.code, doctor.out + doctor.err).toBe(0);
  }, 60_000);

  win.test("install, protect manager, then the installed hook denies a worker's push; the preload never runs", () => {
    const installed = run("install", "--no-link");
    expect(installed.code, installed.out + installed.err).toBe(0);
    const prot = run("protect", "manager");
    expect(prot.code, prot.out + prot.err).toBe(0);

    const settings = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")) as { hooks: Record<string, { hooks: { command: string; args?: string[] }[] }[]> };
    const hook = settings.hooks.PreToolUse!.flatMap((g) => g.hooks).find((h) => unwrapHook(h).args?.join(" ") === HOOK_ARGS.join(" "));
    expect(hook).toBeDefined();
    if (isWin) expect(hook!.command.toLowerCase()).toEndWith("\\system32\\cmd.exe");

    const marker = join(root, "preload-ran");
    const pre = join(root, "pre.ts");
    writeFileSync(pre, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
    const project = join(root, "project");
    mkdirSync(project, { recursive: true });
    const stdin = Buffer.from(JSON.stringify({ session_id: "s", agent_id: "a1", agent_type: "coder", tool_name: "Bash", tool_input: { command: "git push origin main" }, cwd: project }));
    const r = Bun.spawnSync([hook!.command, ...(hook!.args ?? [])], {
      cwd: project, stdin, timeout: 30_000,
      env: { ...env, CLAUDE_PROJECT_DIR: project, BUN_OPTIONS: `--preload ${pre}`, BUN_BE_BUN: "1" }, // test-only: the takeover attempt
    });
    const out = r.stdout.toString();
    expect(r.exitCode, out + r.stderr.toString()).toBe(0);
    expect((JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(existsSync(marker)).toBe(false);
  }, 120_000);

  win.test("dashboard serves /api/session on a free port and stops by pid", async () => {
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = s.port!;
    s.stop(true);
    const proc = Bun.spawn([EXE, "dashboard", "--port", String(port)], { env, cwd: home, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    try {
      let res: Response | undefined;
      for (const end = Date.now() + 30_000; !res && Date.now() < end; ) {
        res = await fetch(`http://127.0.0.1:${port}/api/session`).catch(async () => (await Bun.sleep(250), undefined));
      }
      expect(res?.status).toBe(200);
      expect(await res!.json()).toMatchObject({ write: expect.any(Boolean) });
    } finally {
      process.kill(proc.pid);
      await proc.exited;
    }
    expect(proc.killed || proc.exitCode !== null).toBe(true);
  }, 60_000);

  win.test("host start and stop", async () => {
    const started = run("host", "start", "--json");
    expect(started.code, started.out + started.err).toBe(0);
    const { pid } = JSON.parse(started.out) as { pid: number };
    try {
      expect(JSON.parse(run("host", "status", "--json").out)).toMatchObject({ running: true, pid });
      const stopped = run("host", "stop", "--json");
      expect(stopped.code, stopped.out + stopped.err).toBe(0);
      expect(JSON.parse(stopped.out)).toMatchObject({ stopped: true, pid });
      expect(JSON.parse(run("host", "status", "--json").out)).toMatchObject({ running: false });
    } finally {
      signalGroup(pid, "SIGKILL"); // only when stop failed: the host is already gone otherwise
    }
  }, 120_000);
});
