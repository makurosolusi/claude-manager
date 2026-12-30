import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { CHILD_WAIT_S, LAUNCH_TIMEOUT_MS, LaunchLeftoverError, launchOutsideJob, OUTSIDE_SCRIPT, type OutsideDeps, outsideSpec } from "../src/machine/launch.win.ts";
import { signalGroup } from "../src/machine/process.group.ts";
import { JOB_CSHARP } from "../src/service/service.win32.script.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { type HelperDeps, spawnHelper } from "../src/update/update.run.ts";
import { useTempHome } from "./test.home.ts";
import { winOnly } from "./test.platform.ts";

const ctx = useTempHome();
const EXE = "C:\\Program Files\\cm\\claude-manager.exe";
const ARGV = [EXE, "update", "--crashed"];
const SECRET = "test-only-value"; // stands for a token in the environment
const opts = (env: Record<string, string> = {}) => ({ cwd: "C:\\work", env, log: "C:\\Users\\a&b\\update.log" });

/** PowerShell answers `code` and `text`; taskkill exits with `kill`. */
function outside(code: number, text: string, kill: number | null = 0) {
  const ended: number[] = [];
  const deps: OutsideDeps = {
    run: async (specFor) => (specFor("C:\\t\\pid"), { code, text }),
    endTree: (pid) => (ended.push(pid), kill),
  };
  return { deps, ended };
}

describe("outsideSpec", () => {
  test("argv, log and environment values travel in environment variables only, never in command text", () => {
    const s = outsideSpec(ARGV, { ...opts({ API_TOKEN: SECRET }), out: "C:\\t\\pid" });
    expect(s.argv).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", OUTSIDE_SCRIPT]);
    expect(s.env.CM_LAUNCH_LINE).toBe(`/d /s /c ""%CM_LAUNCH_A0%" "%CM_LAUNCH_A1%" "%CM_LAUNCH_A2%" < NUL >> "%CM_LAUNCH_LOG%" 2>&1"`);
    expect(s.env).toMatchObject({ API_TOKEN: SECRET, CM_LAUNCH_A0: EXE, CM_LAUNCH_LOG: "C:\\Users\\a&b\\update.log", CM_LAUNCH_CWD: "C:\\work", CM_LAUNCH_OUT: "C:\\t\\pid", CM_LAUNCH_EXE: "claude-manager.exe" });
    expect(s.argv.join(" ")).not.toContain(SECRET);
  });

  test("odd environment names and values pass unharmed; hidden drive entries are left out", () => {
    const env = { "ProgramFiles(x86)": "C:\\Program Files (x86)", LINES: "a\r\nb", QUOTED: `say "hi" 'x'`, EQUALS: "a=b=c", "=C:": "C:\\work", "=ExitCode": "0" };
    const s = outsideSpec(ARGV, { ...opts(env), out: "o" });
    const { "=C:": _c, "=ExitCode": _e, ...kept } = env;
    expect(s.env).toMatchObject(kept);
    expect(Object.keys(s.env).filter((n) => n.startsWith("="))).toEqual([]);
  });

  test("a quote or line break in an argument, the log or the folder is refused", () => {
    expect(() => outsideSpec([EXE, 'x"y'], { ...opts(), out: "o" })).toThrow(/quote or line break/);
    expect(() => outsideSpec(ARGV, { ...opts(), log: "C:\\l\nx", out: "o" })).toThrow(/quote or line break/);
    expect(() => outsideSpec(ARGV, { ...opts(), cwd: 'C:\\"', out: "o" })).toThrow(/quote or line break/);
  });
});

describe("OUTSIDE_SCRIPT", () => {
  test("leaves out the script's own variables and drive entries, keeps what cmd expands", () => {
    const left = new RegExp(/-notmatch '([^']+)'/.exec(OUTSIDE_SCRIPT)![1]!, "i"); // the same syntax in .NET and here
    for (const name of ["=C:", "CM_LAUNCH_LINE", "CM_LAUNCH_CWD", "CM_LAUNCH_OUT", "CM_LAUNCH_EXE"]) expect(left.test(name)).toBe(true);
    for (const name of ["CM_LAUNCH_A0", "CM_LAUNCH_A12", "CM_LAUNCH_LOG", "ProgramFiles(x86)", "Path", "MY_CM_LAUNCH_OUT"]) expect(left.test(name)).toBe(false);
  });

  test("a hidden console, a Unicode environment, and the wrapper's pid written before the wait", () => {
    expect(OUTSIDE_SCRIPT).toContain("ShowWindow = [uint16]0");
    expect(OUTSIDE_SCRIPT).toContain("foreach ($flags in 16778256, 1040)"); // 0x1000000 | 0x400 | 0x10, then without breakaway
    expect(OUTSIDE_SCRIPT.indexOf("WriteAllText")).toBeLessThan(OUTSIDE_SCRIPT.indexOf("do {"));
    expect(CHILD_WAIT_S * 1000).toBeLessThan(LAUNCH_TIMEOUT_MS);
  });

  test("holds no double quote (it is a command argument) and its brackets are balanced", () => {
    expect(OUTSIDE_SCRIPT).not.toContain('"');
    const code = OUTSIDE_SCRIPT.replace(/'[^']*'/g, "");
    for (const [open, close] of ["{}", "()", "[]"].map((p) => p.split(""))) expect(code.split(open!).length).toBe(code.split(close!).length);
  });
});

describe("launchOutsideJob", () => {
  test("returns the program's pid, not its wrapper's", async () => {
    const f = outside(0, "100\n200");
    expect(await launchOutsideJob(ARGV, opts(), f.deps)).toBe(200);
    expect(f.ended).toEqual([]);
  });

  test("a WMI return code is an error with its number; nothing was started, so nothing is ended", async () => {
    const f = outside(1, "error: Win32_Process.Create returned 21");
    await expect(launchOutsideJob(ARGV, opts(), f.deps)).rejects.toThrow("Win32_Process.Create returned 21");
    expect(f.ended).toEqual([]);
  });

  test("a wrapper without the program, or a PowerShell cut off after it, is ended before the error", async () => {
    for (const [code, text] of [[1, "100\nerror: no claude-manager.exe under cmd within 10 s"], [143, "100"], [0, "100"]] as const) {
      const f = outside(code, text);
      await expect(launchOutsideJob(ARGV, opts(), f.deps)).rejects.toThrow("through WMI");
      expect(f.ended).toEqual([100]);
    }
  });

  test("a wrapper that is gone already is a plain error; one that cannot be ended is a LaunchLeftoverError", async () => {
    const error = (kill: number | null) => launchOutsideJob(ARGV, opts(), outside(1, "100\nerror: x", kill).deps).catch((e: unknown) => e);
    expect(await error(128)).not.toBeInstanceOf(LaunchLeftoverError);
    expect(await error(1)).toBeInstanceOf(LaunchLeftoverError);
    expect(await error(null)).toBeInstanceOf(LaunchLeftoverError);
  });
});

describe("spawnHelper", () => {
  const log = () => join(ctx.app, "logs", "update.log");

  async function helper(platform: string, outsideJob: HelperDeps["outsideJob"]) {
    const spawns: { argv: string[]; opts: Record<string, unknown> }[] = [];
    const spawn = ((argv: string[], o: Record<string, unknown>) => (spawns.push({ argv, opts: o }), { pid: 77, unref: () => {} })) as unknown as HelperDeps["spawn"];
    const lines = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await spawnHelper(ARGV, log(), { platform, outsideJob, spawn }).catch((e: unknown) => e as Error);
      return { result, spawns, lines: lines.mock.calls.map((c) => String(c[0])) };
    } finally {
      lines.mockRestore();
    }
  }

  test("win32: the helper starts outside the job, with the log and without the chat marker", async () => {
    process.env[HOST_SESSION_ENV] = "chat1";
    try {
      const asked: Parameters<typeof launchOutsideJob>[] = [];
      const r = await helper("win32", async (...a) => (asked.push(a), 200));
      expect(r).toEqual({ result: 200, spawns: [], lines: [] });
      expect(asked).toHaveLength(1);
      expect(asked[0]![0]).toEqual(ARGV);
      expect(asked[0]![1]).toMatchObject({ cwd: process.cwd(), log: log() });
      expect(asked[0]![1].env).not.toHaveProperty(HOST_SESSION_ENV);
      expect(existsSync(dirname(log()))).toBe(true); // cmd's redirect makes the file, not the folder
    } finally {
      delete process.env[HOST_SESSION_ENV];
    }
  });

  const failures: [string, () => ReturnType<typeof outside>, string, number[]][] = [
    ["PowerShell missing", () => ({ ...outside(0, ""), deps: { ...outside(0, "").deps, run: () => Promise.reject(new Error("powershell.exe not found")) } }), "powershell.exe not found", []],
    ["PowerShell fails", () => outside(1, ""), "powershell exited 1", []],
    ["WMI refuses", () => outside(1, "error: Win32_Process.Create returned 2"), "Create returned 2", []],
    ["no helper under the wrapper", () => outside(1, "100\nerror: no\r\nchild"), "error: no child", [100]],
  ];
  for (const [name, make, reason, ended] of failures) {
    test(`win32, ${name}: one line says why, then one helper the old way`, async () => {
      const f = make();
      const order: string[] = [];
      const deps: OutsideDeps = { ...f.deps, endTree: (pid) => (order.push("end"), f.deps.endTree(pid)) };
      const r = await helper("win32", (argv, o) => launchOutsideJob(argv, o, deps).finally(() => order.push("failed")));
      expect(r.result).toBe(77);
      expect(r.spawns).toHaveLength(1);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0]).toContain(reason);
      expect(r.lines[0]).not.toContain("\n");
      expect(f.ended).toEqual(ended);
      expect(order).toEqual(ended.length ? ["end", "failed"] : ["failed"]);
    });
  }

  test("win32: no second helper when the first could not be ended", async () => {
    const r = await helper("win32", (argv, o) => launchOutsideJob(argv, o, outside(1, "100\nerror: x", 1).deps));
    expect(r.result).toBeInstanceOf(LaunchLeftoverError);
    expect(r.spawns).toEqual([]);
  });

  test("macOS and Linux: the same argv, options and environment as before, WMI never asked", async () => {
    for (const platform of ["darwin", "linux"]) {
      const r = await helper(platform, () => Promise.reject(new Error("asked")));
      const { stdout, stderr, env, ...rest } = r.spawns[0]!.opts;
      expect({ result: r.result, lines: r.lines, argv: r.spawns[0]!.argv, rest }).toEqual({ result: 77, lines: [], argv: ARGV, rest: { detached: true, stdin: "ignore" } });
      expect(stdout).toBeNumber();
      expect(stderr).toBe(stdout);
      expect(env).toMatchObject({ PATH: process.env.PATH! });
    }
  });
});

// The real thing: a PowerShell in a kill-on-close job, like the service's supervisor, runs a launcher and ends.
winOnly("WMI and job objects").describe("a program started with launchOutsideJob", () => {
  const CHILD = `import { dlopen, FFIType } from "bun:ffi";
const k = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.ptr } });
const u = dlopen("user32.dll", { IsWindowVisible: { args: [FFIType.ptr], returns: FFIType.bool } });
const hwnd = k.symbols.GetConsoleWindow();
console.log("hello log");
await Bun.write(process.argv[2], JSON.stringify({ pid: process.pid, visible: hwnd !== null && u.symbols.IsWindowVisible(hwnd), odd: process.env.CM_TEST_ODD, x86: process.env["ProgramFiles(x86)"] ?? null }));
setTimeout(() => {}, 60_000);`;
  const LAUNCHER = `import { launchOutsideJob } from ${JSON.stringify(resolve(import.meta.dir, "../src/machine/launch.win.ts"))};
const [child, dir] = process.argv.slice(2);
const inside = Bun.spawn([process.execPath, child, dir + "/inside.json"], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
inside.unref();
const pid = await launchOutsideJob([process.execPath, child, dir + "/outside.json"], { cwd: dir, env: process.env, log: dir + "/out.log" });
await Bun.write(dir + "/pids.json", JSON.stringify({ inside: inside.pid, outside: pid }));
process.exit(0);`;

  test("outlives the job, under the returned pid, with its log and environment and no visible window", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-outside-test-"));
    const at = (name: string) => join(dir, name);
    const json = (name: string) => JSON.parse(readFileSync(at(name), "utf8"));
    const odd = `ünï "quoted"\r\nsecond=line`;
    writeFileSync(at("child.ts"), CHILD);
    writeFileSync(at("launcher.ts"), LAUNCHER);
    writeFileSync(at("job.ps1"), ["$ErrorActionPreference = 'Stop'", "Add-Type -TypeDefinition @'", JOB_CSHARP, "'@", "[CmJob]::Assign([CmJob]::Create(), [System.Diagnostics.Process]::GetCurrentProcess().Handle)", "& $env:CM_TEST_BUN $env:CM_TEST_LAUNCHER $env:CM_TEST_CHILD $env:CM_TEST_DIR", "exit $LASTEXITCODE"].join("\n"));
    let pids: { inside: number; outside: number } | null = null;
    try {
      const env = { ...process.env, CM_TEST_ODD: odd, CM_TEST_BUN: process.execPath, CM_TEST_LAUNCHER: at("launcher.ts"), CM_TEST_CHILD: at("child.ts"), CM_TEST_DIR: dir };
      const job = Bun.spawn(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", at("job.ps1")], { env, stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true, timeout: 60_000 });
      const [err, code] = await Promise.all([new Response(job.stderr).text(), job.exited]);
      expect({ code, err }).toEqual({ code: 0, err: "" });
      pids = json("pids.json") as { inside: number; outside: number };
      for (const end = Date.now() + 15_000; !existsSync(at("outside.json")) && Date.now() < end; ) await Bun.sleep(100);
      await Bun.sleep(1000);
      expect({ inside: pidAlive(pids.inside), outside: pidAlive(pids.outside) }).toEqual({ inside: false, outside: true });
      expect(json("outside.json")).toEqual({ pid: pids.outside, visible: false, odd, x86: process.env["ProgramFiles(x86)"] ?? null });
      expect(readFileSync(at("out.log"), "utf8")).toContain("hello log");
    } finally {
      if (pids) signalGroup(pids.outside, "SIGKILL");
      // The killed child and its wrapper hold the folder and the log until Windows has cleared them away.
      for (const end = Date.now() + 20_000; ; await Bun.sleep(250)) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch (err) {
          if (Date.now() > end) throw err;
        }
      }
    }
  }, 90_000);
});
