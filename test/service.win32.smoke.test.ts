import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { isWin } from "./test.platform.ts";

// Windows CI only (GitHub runners set CI): the real Task Scheduler service, driven through the compiled exe in a
// throwaway HOME and CLAUDE_MANAGER_HOME on a free non-default port, never the runner's profile or port 5757. The task
// name is machine-wide, so this never runs on a developer's own PC.
const EXE = resolve(import.meta.dir, "..", "dist", "qa", "claude-manager.exe");
const TASK = "claude-manager";
const UP_MS = 60_000;
const DOWN_MS = 20_000;
const POLL_MS = 500;

describe.skipIf(!(isWin && process.env.CI))("Windows service smoke (Task Scheduler)", () => {
  let root = "";
  let appHome = "";
  let port = 0;
  let env: Record<string, string> = {};
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([EXE, ...args], { env, cwd: root, stdin: "ignore", timeout: 120_000 });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const task = (...args: string[]) => Bun.spawnSync(["schtasks.exe", ...args, "/TN", TASK], { stdin: "ignore", timeout: 30_000 }).exitCode;
  const answers = () => fetch(`http://127.0.0.1:${port}/api/session`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  /**
   * Every registered dashboard as `pid@startedAt`. A pid alone is not an identity: Windows hands a freed pid to the next
   * process, so a restarted dashboard can come up under the pid of the one that was just ended and overwrite its file.
   */
  const dashboards = () => {
    const dir = join(appHome, "run", "dashboards");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
      const startedAt = (JSON.parse(readFileSync(join(dir, f), "utf8")) as { startedAt?: string }).startedAt;
      return `${f.slice(0, -5)}@${startedAt}`;
    });
  };
  const pidOf = (key: string) => Number(key.split("@")[0]);
  /** What a failed run needs to be read from CI logs: the daemon log, the task, the process tree and who holds the port. Printed only on failure. */
  function diagnostics() {
    const ps = (script: string) => {
      const r = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdin: "ignore", timeout: 30_000 });
      return r.stdout.toString() + r.stderr.toString();
    };
    const log = join(appHome, "logs", "daemon.log");
    return [
      `time ${new Date().toISOString()}, port ${port}, dashboards ${dashboards().join(" ") || "none"}`,
      `--- daemon.log\n${existsSync(log) ? readFileSync(log, "utf8").slice(-4000) : "(none)"}`,
      `--- task\n${ps(`Get-ScheduledTask -TaskName '${TASK}' | Get-ScheduledTaskInfo | Format-List State, LastRunTime, LastTaskResult; (Get-ScheduledTask -TaskName '${TASK}').State`)}`,
      `--- processes\n${ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'claude-manager|powershell|cmd|bun' } | ForEach-Object { '{0} ppid={1} {2} created={3:o} :: {4}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CreationDate, $_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)) }")}`,
      `--- netstat\n${Bun.spawnSync(["netstat.exe", "-ano"], { stdin: "ignore" }).stdout.toString().split("\n").filter((l) => l.includes(`:${port} `)).join("\n") || "(port not in netstat)"}`,
    ].join("\n");
  }
  async function until(what: string, ms: number, ok: () => boolean | Promise<boolean>) {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(POLL_MS)) if (await ok()) return;
    throw new Error(`timed out waiting for ${what} (port ${port}, dashboards ${dashboards().join(" ") || "none"})`);
  }
  /** A dashboard (see `dashboards`) that is answering and was not in `old`. */
  const freshDashboard = async (what: string, old: string[]) => {
    let key = "";
    await until(what, UP_MS, async () => ((key = dashboards().find((k) => !old.includes(k)) ?? ""), key !== "" && (await answers())));
    if (old.some((k) => pidOf(k) === pidOf(key))) console.log(`pid ${pidOf(key)} was handed to the new dashboard (${what}): ${old.filter((k) => pidOf(k) === pidOf(key)).join(" ")} -> ${key}`);
    return key;
  };

  beforeAll(async () => {
    if (!existsSync(EXE)) await buildBinary(EXE);
    root = realpathSync(mkdtempSync(join(tmpdir(), "cm-svc-smoke-")));
    appHome = join(root, "app");
    const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    port = free.port!;
    free.stop(true);
    mkdirSync(join(appHome, "bin"), { recursive: true });
    copyFileSync(EXE, join(appHome, "bin", "claude-manager.exe")); // the live binary `service install` runs
    writeFileSync(join(appHome, "config.json"), JSON.stringify({ dashboardPort: port }));
    env = { ...(process.env as Record<string, string>), HOME: root, USERPROFILE: root, CLAUDE_MANAGER_HOME: appHome, CLAUDE_CONFIG_DIR: join(root, ".claude") };
  }, 180_000);

  afterAll(() => {
    if (!root) return;
    Bun.spawnSync([EXE, "service", "uninstall"], { env, cwd: root, stdin: "ignore", timeout: 60_000 });
    task("/End"); // only when uninstall failed: both are no-ops on a task that is gone
    task("/Delete", "/F");
    for (const key of dashboards()) Bun.spawnSync(["taskkill", "/PID", String(pidOf(key)), "/T", "/F"], { stdin: "ignore" });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  test("install starts it, restart and a crash bring a new pid, stop frees the port, uninstall removes the task", async () => {
    try {
      await lifecycle();
    } catch (e) {
      console.error(`service smoke failed, diagnostics:\n${diagnostics()}`);
      throw e;
    }
  }, 840_000);

  async function lifecycle() {
    const installed = run("service", "install");
    expect(installed.code, installed.out).toBe(0);
    const first = await freshDashboard("the dashboard after install", []);
    expect(task("/Query")).toBe(0);
    expect(run("service", "status", "--json").out).toContain('"running":true');

    const restarted = run("service", "restart");
    expect(restarted.code, restarted.out).toBe(0);
    const second = await freshDashboard("the dashboard after restart", [first]);

    // SPIKE: jangan merge - stress the restart to reproduce the flake
    const prev = [first, second];
    for (let i = 0; i < 40; i++) {
      const t0 = Date.now();
      const r = run("service", "restart");
      const t1 = Date.now();
      console.log(`stress ${i}: restart code ${r.code} took ${t1 - t0} ms`);
      expect(r.code, r.out).toBe(0);
      prev.push(await freshDashboard(`the dashboard after stress restart ${i}`, prev));
      console.log(`stress ${i}: up after ${Date.now() - t1} ms`);
    }
    // A crash (not a restart request): the script starts it again after its throttle.
    Bun.spawnSync(["taskkill", "/PID", String(pidOf(prev[prev.length - 1]!)), "/F"], { stdin: "ignore" });
    await freshDashboard("the dashboard after a crash", prev);

    const stopped = run("service", "stop");
    expect(stopped.code, stopped.out).toBe(0);
    await until("the port to be free (no orphaned dashboard)", DOWN_MS, async () => !(await answers()));
    expect(run("service", "status", "--json").out).toContain('"running":false');

    const removed = run("service", "uninstall");
    expect(removed.code, removed.out).toBe(0);
    expect(task("/Query")).not.toBe(0);
    expect(existsSync(join(appHome, "claude-manager.task.xml"))).toBe(false);
  }
});
