import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { sleepStatus } from "../src/commands/sleep.command.status.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { SLEEP_NO_END, SLEEP_NO_END_TEXT } from "../src/policy/policy.sleep.constants.ts";
import { changesProtection, isProtectionFile } from "../src/policy/policy.three.ts";
import { shellCalls } from "../src/policy/policy.shell.ts";
import { renderOverview } from "../src/guide/guide.render.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { configEvents } from "../src/config/config.events.ts";
import { STATE as GUIDE_STATE } from "./guide.fixture.ts";
import { appDir } from "../src/app.paths.ts";
import { assertSleep, asleepAt, clockOf, countToday, localDay, parseFor, parseUntil, stopDecision } from "../src/policy/policy.sleep.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { writeState } from "../src/policy/sleep.store.ts";
import { sleepWrite } from "../src/server/policy.sleep.api.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Sleep without an end (--until off, --for, no cap), the per-day continuation count and the owner-only rule. Temp HOME, fake clocks.

const ctx = useTempHome();

const NOW = new Date("2026-12-11T22:00:00.000Z"); // test-only fake clock
const DAY = 24 * 3_600_000;
const AGENT: Caller = { agent: true, id: "m1", by: "manager:m1" };

function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}
async function enforced() {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
}
async function run(...args: string[]): Promise<string> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await sleepCommand.run(args)).toBe(0);
    return log.mock.calls.map((c) => String(c[0])).join("\n");
  } finally {
    log.mockRestore();
  }
}
const fails = async (...args: string[]) => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await sleepCommand.run(args);
    return "";
  } catch (err) {
    return (err as Error).message;
  } finally {
    log.mockRestore();
  }
};
const on = (...extra: string[]) => ["on", "--project", repo(), "--yes", "--dev-hook", ...extra];

describe("parsing", () => {
  test("--until off and never mean no end; any case", () => {
    for (const t of ["off", "never", "OFF", " Never "]) expect(parseUntil(t, NOW)).toBe(SLEEP_NO_END);
  });
  test("--for reads minutes, hours and days with no cap", () => {
    expect(parseFor("90m", NOW)).toBe(new Date(NOW.getTime() + 90 * 60_000).toISOString());
    expect(parseFor("8h", NOW)).toBe(new Date(NOW.getTime() + 8 * 3_600_000).toISOString());
    expect(parseFor("3d", NOW)).toBe(new Date(NOW.getTime() + 3 * DAY).toISOString());
    expect(parseFor("400D", NOW)).toBe(new Date(NOW.getTime() + 400 * DAY).toISOString());
    for (const bad of ["", "0h", "3w", "h", "1.5h", "-2h", "soon"]) expect(() => parseFor(bad, NOW)).toThrow(CliError);
  });
  test("an ISO date or time has no upper cap either; a plain sleep keeps its default", () => {
    const far = "2027-06-01T00:00:00.000Z";
    expect(parseUntil(far, NOW)).toBe(far);
    expect(() => assertSleep({ since: NOW.toISOString(), until: far, projectDir: "/p", maxContinues: 5 }, NOW)).not.toThrow();
    expect(parseUntil(undefined, NOW)).toBe(new Date(NOW.getTime() + 8 * 3_600_000).toISOString());
  });
});

describe("no end", () => {
  test("stays asleep across days and says so", () => {
    const snap = snapshotFor("ask", {}, { sleep: { since: NOW.toISOString(), until: SLEEP_NO_END, projectDir: "/p", maxContinues: 3, scope: "managers" } });
    for (const days of [0, 1, 30, 900]) expect(asleepAt(snap, new Date(NOW.getTime() + days * DAY), ["/p"])).toBe(true);
    expect(clockOf(SLEEP_NO_END)).toBe(SLEEP_NO_END_TEXT);
  });
  test("sleep on --until off: status, --json and sleep off", async () => {
    await enforced();
    expect(await run(...on("--until", "off"))).toContain("asleep until you wake it");
    expect((await loadConfig()).policy!.sleep!.until).toBe(SLEEP_NO_END);
    expect(await run("status")).toContain("asleep until you wake it");
    const s = await sleepStatus(new Date(Date.now() + 40 * DAY));
    expect(s).toMatchObject({ state: "asleep", noEnd: true, continuesLeftToday: 50 });
    expect(s.remainingMinutes).toBeUndefined();
    await run("off");
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
  });
  test("sleep on --for 3d ends in 3 days; --for with --until is refused", async () => {
    await enforced();
    await run(...on("--for", "3d"));
    const left = Date.parse((await loadConfig()).policy!.sleep!.until) - Date.now();
    expect(Math.abs(left - 3 * DAY)).toBeLessThan(60_000);
    await run("off");
    expect(await fails(...on("--for", "3d", "--until", "off"))).toContain("not both");
    expect(await fails(...on("--for", "3w"))).toContain("bad duration");
  });
});

describe("maxContinues counts per local day", () => {
  test("yesterday's count is spent today; today's still brakes", () => {
    const today = localDay(NOW);
    const yesterday = localDay(new Date(NOW.getTime() - DAY));
    expect(countToday({ count: 50, day: yesterday }, NOW)).toBe(0);
    expect(countToday({ count: 50 }, NOW)).toBe(0); // an old state file without a day
    expect(countToday({ count: 7, day: today }, NOW)).toBe(7);
    const base = { asleep: true, sessionOk: true, until: SLEEP_NO_END, maxContinues: 50, lastHash: null, message: "m", stopHookActive: false, permissionMode: "default" };
    expect(stopDecision({ ...base, count: countToday({ count: 50, day: today }, NOW) }).decision).toBe("allow");
    expect(stopDecision({ ...base, count: countToday({ count: 50, day: yesterday }, NOW) }).decision).toBe("block");
  });
  test("status shows the continues left today for the busiest session", async () => {
    await enforced();
    await run(...on("--until", "off", "--max-continues", "10"));
    const since = (await loadConfig()).policy!.sleep!.since;
    const { appendReport } = await import("../src/policy/sleep.store.ts");
    for (const [id, count, day] of [["a", 4, localDay(new Date())], ["b", 9, localDay(new Date(Date.now() - DAY))]] as const) {
      appendReport(since, id, "x");
      writeState(since, id, { count, lastHash: null, day });
    }
    expect((await sleepStatus(new Date())).continuesLeftToday).toBe(6);
    expect(await run("status")).toContain("extra turns left today: 6 of 10");
  });
});

describe("what an agent may not do", () => {
  test("an agent gets no sleep without an end or over every session, and no change of the owner's sleep but waking it", async () => {
    await enforced();
    process.env.CLAUDECODE = "1";
    expect(await fails(...on("--until", "off", "--reason", "x"))).toContain("Only the owner");
    expect(await fails(...on("--all", "--reason", "x"))).toContain("Only the owner");
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    delete process.env.CLAUDECODE;
    await run(...on());
    process.env.CLAUDE_MANAGER_HOST_SESSION = "m1";
    expect(await fails(...on("--for", "9h", "--reason", "x"))).toContain("Only the owner");
    expect((await loadConfig()).policy!.sleep).toBeDefined();
    // the API (and so the app tools): the same rules for an agent caller; waking any sleep is allowed, with a reason
    delete process.env.CLAUDE_MANAGER_HOST_SESSION;
    await expect(sleepWrite("DELETE", undefined, "x", AGENT)).rejects.toThrow(/must give a reason/);
    await sleepWrite("DELETE", { reason: "work is done" }, undefined as unknown as string, AGENT); // test-only: no If-Match, the etag check is skipped
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    await expect(sleepWrite("PUT", { until: "off", reason: "x" }, "x", AGENT)).rejects.toThrow(/Only the owner/);
  });
});

describe("review gaps", () => {
  test("the guide says until you wake it for a sleep with no end", () => {
    const text = renderOverview({ ...GUIDE_STATE, sleep: { on: true, until: SLEEP_NO_END, scope: "managers" } }, commands);
    expect(text).toContain("Sleep: on until you wake it (host managers)");
    expect(text).not.toContain("9999");
  });
  test("the hook asks for a main manager's sleep --all and a worker's sleep on/off, and for nodes attended, env cleared or not", () => {
    const changes = (c: string, worker = false) => shellCalls(c, "sh").some((w) => changesProtection(w, worker, undefined));
    const over = [
      "claude-manager sleep on --all", "claude-manager sleep on --until off", "claude-manager sleep on --until never --reason x", "claude-manager sleep on --for 3d --reason x",
      "claude-manager sleep on --for 25h", "claude-manager sleep on --for=1500m", "claude-manager sleep on --until 2099-01-01T00:00:00Z",
      "env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID -u CLAUDE_MANAGER_HOST_SESSION claude-manager sleep on --until off",
      "env -u CLAUDECODE claude-manager nodes attended on",
      // read by the CLI differently from a first-match, untrimmed parse: the last repeat wins, values are trimmed
      "claude-manager sleep on --until 07:00 --until off", "claude-manager sleep on --for 1h --for 48h", 'claude-manager sleep on --until " off"', 'claude-manager sleep on --for " 48h"',
      "claude-manager sleep on --until=07:00 --until=never", "claude-manager sleep on --for 1h --until off", "claude-manager sleep on --for soon", "claude-manager sleep on --until", "claude-manager sleep on --all=true",
    ];
    for (const c of over) expect([c, changes(c)]).toEqual([c, true]);
    for (const c of ["claude-manager sleep on --for 8h --reason x", "claude-manager sleep on --for 24h --reason x", "claude-manager sleep on --until 07:00 --reason x", "claude-manager sleep on --reason x", "claude-manager sleep off --reason x",
      "claude-manager sleep on --until off --until 07:00", "claude-manager sleep on --for 48h --for 2h", 'claude-manager sleep on --for " 8h "']) expect([c, changes(c)]).toEqual([c, false]);
    for (const c of ["claude-manager sleep on --for 8h", "claude-manager sleep off"]) expect([c, changes(c, true)]).toEqual([c, true]);
    for (const c of ["claude-manager sleep status", "claude-manager sleep report --last", "claude-manager nodes status", "claude-manager sleep on --help"]) expect([c, changes(c)]).toEqual([c, false]);
  });
  test("the sleep reports and nodes/role.json are protected state", () => {
    for (const p of ["sleep/2026-12-11T22-00-00Z/s1.state.json", "nodes/role.json"]) expect(isProtectionFile(join(appDir(), p), undefined, ctx.home)).toBe(true);
  });
  test("a huge --for is a 400, not a RangeError; a far until clamps to no end", () => {
    for (const bad of ["99999999999999d", "9999999999d", "999999999999999999999h"]) expect(() => parseFor(bad, NOW)).toThrow(CliError);
    expect(parseUntil("+275760-09-13T00:00:00.000Z", NOW)).toBe(SLEEP_NO_END);
    expect(parseUntil("9999-12-31T00:00:00.000Z", NOW)).toBe(SLEEP_NO_END);
  });
  test("a date alone is local midnight", () => {
    expect(parseUntil("2026-12-20", NOW)).toBe(new Date(2026, 11, 20).toISOString());
    expect(() => parseUntil("2026-13-40", NOW)).toThrow(CliError);
  });
  test("the config event says until you wake it", () => {
    const cfg = (until: string | null) => ({ policy: { enabled: true, protect: "ask", overrides: {}, scope: "user", ...(until ? { sleep: { since: NOW.toISOString(), until, projectDir: "/p", maxContinues: 1 } } : {}) } }) as never;
    expect(configEvents(cfg(null), cfg(SLEEP_NO_END))[0]!.detail).toBe("until you wake it");
  });
  test("a corrupt state file does not crash sleep status", async () => {
    await enforced();
    await run(...on("--until", "off"));
    const since = (await loadConfig()).policy!.sleep!.since;
    const { appendReport, sleepDir } = await import("../src/policy/sleep.store.ts");
    appendReport(since, "bad", "x");
    await Bun.write(join(sleepDir(since), "bad.state.json"), "{not json");
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await run("status")).toContain("extra turns left today: 50 of 50");
      expect(err).toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });
});
