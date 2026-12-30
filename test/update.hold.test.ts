import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { previousInfoPath } from "../src/install/previous.binary.ts";
import { pidAlive } from "../src/storage/file.lock.owner.ts";
import { readStarts, recordStart } from "../src/update/update.crash.ts";
import { updateStatePath } from "../src/update/update.run.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Real processes in a temp home: a dashboard at its fourth start, and the helper it waits for. Only the helper's work is
// a stand-in; the check, the state file, the watch and the exit are the real ones.

const ctx = useTempHome();
const MIN = 60_000;
const src = (path: string) => JSON.stringify(join(import.meta.dir, "../src", path));

const DASHBOARD = `
import { startCrashGuard } from ${src("commands/dashboard.crash.ts")};
import { realRunDeps, updateInstallable } from ${src("update/update.run.ts")};
const [helper, how] = process.argv.slice(2);
const real = realRunDeps(true);
const run = () => ({
  ...real,
  installable: (opts) => updateInstallable({ ...opts, execPath: "/opt/cm" }),
  spawn: (_argv, log) => real.spawn([process.execPath, helper, how], log),
});
const guard = startCrashGuard(false, { supervised: true, run, now: Date.now, sleep: Bun.sleep, steadyAfterMs: 60_000, forgetStop: () => {} });
await guard.goBackIfCrashing({ bind: undefined, port: 5757 });
console.log("database opens");
process.exit(3);
`;

const HELPER = `
import { readFileSync } from "node:fs";
import { updateStatePath } from ${src("update/update.run.ts")};
import { writeStateFile } from ${src("update/update.progress.ts")};
const how = process.argv[2];
await Bun.sleep(700); // the dashboard is holding still by now
if (how === "dies") process.exit(1);
if (how === "ready") writeStateFile(updateStatePath(), JSON.stringify({ ...JSON.parse(readFileSync(updateStatePath(), "utf8")), phase: "ready" }));
setTimeout(() => {}, 20_000);
`;

function crashing(): void {
  const put = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  const at = new Date(Date.now() - 60 * MIN).toISOString();
  put(join(ctx.app, "bin", "live.json"), { version: pkg.version, at });
  put(previousInfoPath(), { version: "0.0.1", sha256: null, keptAt: at, data: {} });
  for (const ago of [5, 4, 2]) recordStart(pkg.version, Date.now() - ago * MIN);
}

function dashboard(how: string) {
  crashing();
  writeFileSync(join(ctx.home, "helper.ts"), HELPER);
  writeFileSync(join(ctx.home, "dashboard.ts"), DASHBOARD);
  return Bun.spawn([process.execPath, join(ctx.home, "dashboard.ts"), join(ctx.home, "helper.ts"), how], { stdout: "pipe", stderr: "pipe", env: process.env, timeout: 15_000 });
}

/** The helper outlives the dashboard by design: the test ends it. */
async function endHelper(): Promise<void> {
  const { pid } = JSON.parse(readFileSync(updateStatePath(), "utf8")) as { pid: number };
  if (pidAlive(pid)) process.kill(pid, "SIGKILL");
  while (pidAlive(pid)) await Bun.sleep(10);
}

const unix = posixOnly("signals and process groups");

unix.describe("a dashboard that holds still", () => {
  test("leaves with 75 at ready, the database never opened, its start ended on purpose", async () => {
    const proc = dashboard("ready");
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    await endHelper();
    expect({ code, opened: out.includes("database opens") }).toEqual({ code: 75, opened: false });
    expect(readStarts().starts.at(-1)!.end).toBe("purpose");
    expect(readStarts().tried).toStartWith(`${pkg.version}@`);
  }, 20_000);

  test("goes on within seconds when the helper dies", async () => {
    const began = Date.now();
    const proc = dashboard("dies");
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect({ code, opened: out.includes("database opens") }).toEqual({ code: 3, opened: true });
    expect(err).toContain("the update helper stopped unexpectedly");
    expect(Date.now() - began).toBeLessThan(8_000);
  }, 20_000);

  test("ends at once on SIGTERM, on purpose", async () => {
    const proc = dashboard("works");
    while (!readStarts().tried && proc.exitCode === null) await Bun.sleep(20);
    const asked = Date.now();
    proc.kill("SIGTERM");
    await proc.exited;
    const took = Date.now() - asked;
    await endHelper();
    expect(proc.signalCode).toBe("SIGTERM");
    expect(took).toBeLessThan(2_000);
    expect(readStarts().starts.at(-1)!.end).toBe("purpose");
  }, 20_000);
});

describe("a config that cannot be read", () => {
  test("is a recorded, failed start that asks about going back, and the error is shown as before", async () => {
    crashing();
    writeFileSync(join(ctx.app, "config.json"), "{ broken");
    const run = async (supervised: boolean) => {
      const env = { ...process.env, CLAUDE_MANAGER_SUPERVISED: supervised ? "1" : "" };
      const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), "dashboard", "--port", "1"], { stdout: "pipe", stderr: "pipe", env, timeout: 15_000 });
      const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      return { err: err.trim(), code };
    };
    const byHand = await run(false);
    expect(byHand.code).not.toBe(0);
    expect(byHand.err).toContain("config.json");
    expect(readStarts().starts).toHaveLength(3);
    const service = await run(true);
    expect(service.code).toBe(byHand.code);
    expect(service.err).toEndWith(byHand.err);
    expect(service.err).toContain('going back from ' + pkg.version + ' did not start: running from source'); // the real check was reached
    expect(readStarts().starts).toHaveLength(4);
    expect(readStarts().starts.at(-1)!.end).toBeUndefined();
  }, 40_000);
});
