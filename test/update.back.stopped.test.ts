import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dashboardsDir } from "../src/server/dashboard.registry.ts";
import * as service from "../src/service/service.manager.ts";
import { type BackDeps, runGoBack } from "../src/update/update.back.ts";
import { goBackFromTerminal } from "../src/update/update.back.terminal.ts";
import { type HelperDeps, runUpdateHelper } from "../src/update/update.helper.ts";
import { fileProgress, type UpdateRunState } from "../src/update/update.progress.ts";
import * as rollback from "../src/update/update.rollback.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NEW = "3.36.0"; // test-only
const OLD = "3.35.0"; // test-only
const STAYS = "The dashboard stays stopped, as you left it";

function recorder() {
  const states: UpdateRunState[] = [];
  const init: UpdateRunState = { phase: "starting", step: "", done: 0, total: null, from: OLD, to: null, pid: 1, supervised: true };
  return { p: fileProgress("/unused", init, (_p, text) => void states.push(JSON.parse(text))), states };
}

/** Both runs' fakes; the service counts as stopped from poll `stopAt` on. */
function fakes(stopAt: number, over: Partial<BackDeps & HelperDeps> = {}) {
  let t = 0;
  let asked = 0;
  const calls: string[] = [];
  const deps: BackDeps & HelperDeps = {
    current: OLD,
    assertReady: async () => {},
    fetchTag: async () => `v${NEW}`,
    install: async () => {},
    liveAhead: async () => undefined,
    holdBack: (v) => void calls.push(`hold ${v}`),
    previous: async () => ({ version: "3.34.0", sha256: "x", keptAt: "", data: {} }),
    data: () => ({}),
    kept: async () => true,
    useKept: async () => {},
    download: async () => {},
    leave: (v) => (calls.push(`leave ${v}`), () => void calls.push("stay")),
    finish: async () => "",
    restore: async () => void calls.push("restore"),
    dropPrevious: () => void calls.push("drop"),
    answers: async () => false,
    health: async () => "no-route",
    restartService: async () => void calls.push("restart"),
    stopped: async () => asked++ >= stopAt,
    resetFailed: async () => {},
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...over,
  };
  return { deps, calls, time: () => t };
}

describe("stopped by the owner during the wait", () => {
  test("an update ends done: not held back, nothing put back or restarted", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes(3);
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(states.at(-1)).toMatchObject({ phase: "done", step: `Updated to ${NEW}. ${STAYS}` });
    expect(calls).toEqual(["drop"]);
  });

  test("a going back ends done: the version left stays left", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes(3);
    expect(await runGoBack(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(states.at(-1)).toMatchObject({ phase: "done", step: `Went back to 3.34.0. ${STAYS}` });
    expect(calls).toEqual([`leave ${OLD}`, "drop"]);
  });

  test("going live failed: still rolled back, without the wait or a restart", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const { p, states } = recorder();
    const { deps, calls, time } = fakes(0, { finish: async () => { throw new Error("exit 3"); } });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(states.at(-1)?.phase).toBe("rolled-back");
    expect(calls).toEqual(["restore", `hold ${NEW}`]);
    expect(time()).toBe(0);
    log.mockRestore();
  });

  test("not stopped and the old version silent after a rollback: restarted exactly once", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const { deps, calls } = fakes(Number.POSITIVE_INFINITY);
    expect(await runUpdateHelper(recorder().p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls.filter((c) => c === "restart")).toEqual(["restart"]);
    log.mockRestore();
  });
});

describe("the other binary's --finish", () => {
  const spies: { mockRestore: () => void }[] = [];
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));
  const stopped = (value: boolean) => spies.push(spyOn(service, "isStoppedOnPurpose").mockResolvedValue(value));

  test("a rollback of a stopped service is told to leave the dashboard alone", async () => {
    const dir = join(process.env.HOME!, "bin");
    mkdirSync(dir, { recursive: true });
    const target = join(dir, "claude-manager");
    writeFileSync(target, "NEW");
    writeFileSync(rollback.previousPath(target), "OLD");
    const runs: string[][] = [];
    for (const isStopped of [true, false]) {
      await rollback.restorePrevious(target, { stopped: async () => isStopped, resetFailed: async () => {}, run: async (argv) => (runs.push(argv.slice(1)), { code: 0, stdout: "" }) });
    }
    expect(runs).toEqual([["update", "--finish", "--no-dashboard"], ["update", "--finish"]]);
  });

  test("`update --back` in the terminal passes --no-dashboard only for a stopped service", async () => {
    const seen: unknown[] = [];
    spies.push(spyOn(rollback, "finishIn").mockImplementation(async (_target, opts) => (seen.push(opts), "")));
    spies.push(spyOn(console, "log").mockImplementation(() => {}));
    const { finish: _finish, ...over } = fakes(0).deps;
    for (const isStopped of [true, false]) {
      stopped(isStopped);
      expect(await goBackFromTerminal(OLD, { yes: true, noLink: false, ask: null }, over, async () => null)).toBe(0);
    }
    expect(seen).toEqual([{ noLink: false, dashboard: false }, { noLink: false }]);
  });
});

test("`update --back` finds the dashboard that comes back on another port", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("", { status: 404 }) });
  const entry = join(dashboardsDir(), `${process.pid}.json`);
  try {
    const finish = async () => {
      mkdirSync(dashboardsDir(), { recursive: true });
      writeFileSync(entry, JSON.stringify({ pid: process.pid, port: server.port, version: "3.34.0", startedAt: new Date().toISOString(), agentSession: null }));
      return "";
    };
    const { answers: _answers, health: _health, ...over } = fakes(Number.POSITIVE_INFINITY, { finish }).deps;
    // test-only: nothing listens on port 1, where the dashboard was before
    expect(await goBackFromTerminal(OLD, { yes: true, noLink: false, ask: null }, over, async () => "http://127.0.0.1:1")).toBe(0);
  } finally {
    rmSync(entry, { force: true });
    log.mockRestore();
    await server.stop(true);
  }
});
