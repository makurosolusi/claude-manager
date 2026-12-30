import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dashboardsDir } from "../src/server/dashboard.registry.ts";
import { backDeps } from "../src/update/update.back.ts";
import { ANSWER_WAIT_MS, type HelperDeps, helperDeps, runUpdateHelper } from "../src/update/update.helper.ts";
import { fileProgress, type FileProgress, type UpdatePhase, type UpdateRunState } from "../src/update/update.progress.ts";
import { finishIn, keepPrevious, previousPath, resetSystemdFailed, restorePrevious, type RunFinish } from "../src/update/update.rollback.ts";
import { installRelease, type ReleaseSource } from "../src/update/update.service.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const FROM = "1.0.0"; // test-only
const TAG = "v2.0.0"; // test-only
const ASSET = "claude-manager-linux-x64";
const NEW_BIN = "#!/bin/sh\necho 2.0.0\n"; // test-only: a stand-in release that reports TAG's version
const HOST_LINE = "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0";

let dir: string;
let target: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-helper-"));
  target = join(dir, "claude-manager");
  writeFileSync(target, "OLD", { mode: 0o755 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A progress that records every state it writes. */
function recorder(): { p: FileProgress; states: UpdateRunState[]; phases: () => UpdatePhase[] } {
  const states: UpdateRunState[] = [];
  const init: UpdateRunState = { phase: "starting", step: "Starting…", done: 0, total: null, from: FROM, to: null, pid: 1, supervised: true };
  const p = fileProgress("/unused", init, (_p, text) => void states.push(JSON.parse(text)));
  const phases = () => states.map((s) => s.phase).filter((ph, i, all) => ph !== all[i - 1]);
  return { p, states, phases };
}

/** Fake system: a clock the fake sleep advances, and call logs. */
function fakes(over: Partial<HelperDeps> = {}) {
  let t = 0;
  const calls: string[] = [];
  const deps: HelperDeps = {
    current: FROM,
    assertReady: async () => void calls.push("ready"),
    fetchTag: async () => TAG,
    install: async () => void calls.push("install"),
    finish: async () => (calls.push("finish"), `live binary 2.0.0; host restarted (pid 9)\n${HOST_LINE}\n`),
    restore: async () => void calls.push("restore"),
    liveAhead: async () => undefined,
    holdBack: (v) => void calls.push(`hold ${v}`),
    dropPrevious: () => void calls.push("drop"),
    answers: async () => (calls.push("answers"), true),
    health: async () => "no-route",
    restartService: async () => void calls.push("restart"),
    stopped: async () => false,
    resetFailed: async () => void calls.push("reset"),
    sleep: async (ms) => void (t += ms),
    now: () => t,
    ...over,
  };
  return { deps, calls };
}

describe("runUpdateHelper", () => {
  test("with the dashboard supervised: check, download, restart engine, ready, done; the host line is kept", async () => {
    const { p, states, phases } = recorder();
    const { deps, calls } = fakes();
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(phases()).toEqual(["starting", "checking", "downloading", "restarting", "ready", "done"]);
    expect(calls).toEqual(["ready", "install", "finish", "reset", "answers", "drop"]); // the old binary is deleted once the new one answered
    expect(states.find((s) => s.phase === "ready")).toMatchObject({ to: "2.0.0", hostLine: HOST_LINE });
    expect(states.at(-1)).toMatchObject({ phase: "done", to: "2.0.0", from: FROM });
  });

  test("a dashboard started by hand: the binary and host update, then it says to restart the dashboard; no wait, no rollback", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes();
    expect(await runUpdateHelper(p, { awaitDashboard: false }, deps)).toBe(0);
    expect(calls).toEqual(["ready", "install", "finish", "drop"]);
    const last = states.at(-1)!;
    expect(last.phase).toBe("done-by-hand");
    expect(last.step).toContain("restart it yourself");
    expect(last.hostLine).toBe(HOST_LINE);
  });

  test("the new dashboard never answers: after 60 s the old binary comes back and the run ends rolled-back", async () => {
    const { p, states, phases } = recorder();
    const { deps, calls } = fakes({ answers: async () => false });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual(["ready", "install", "finish", "reset", "restore", "hold 2.0.0", "restart"]); // not offered here again; nothing answered after it, so the service is restarted
    expect(phases()).toEqual(["starting", "checking", "downloading", "restarting", "ready", "rolling-back", "rolled-back"]);
    expect(states.at(-1)?.error).toBe(`2.0.0 did not answer within ${ANSWER_WAIT_MS / 1000} s`);
    expect(states.at(-1)?.step).toBe(`Back on ${FROM}`);
  });

  test("going live fails: the old binary comes back", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ finish: async () => { throw new Error("exit 3"); } });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual(["ready", "install", "restore", "hold 2.0.0", "answers"]); // the old one answers: nothing to start
    expect(states.at(-1)).toMatchObject({ phase: "rolled-back", error: "exit 3" });
  });

  test("a rollback that fails too ends failed and names both causes", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ answers: async () => false, restore: async () => { throw new Error("prev missing"); } });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls.at(-1)).toBe("restart"); // something must run, whichever version is in place
    expect(states.at(-1)?.phase).toBe("failed");
    expect(states.at(-1)?.error).toContain("did not answer");
    expect(states.at(-1)?.error).toContain("prev missing");
  });

  test("a failed download or check ends failed with no rollback (nothing was swapped)", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ install: async () => { throw new Error("checksum mismatch"); } });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual(["ready"]); // finish and restore never ran
    expect(states.at(-1)).toMatchObject({ phase: "failed", error: "checksum mismatch" });
  });

  test("sleep mode (or an app-managed copy) stops it before anything is fetched", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ assertReady: async () => { throw new Error("sleep mode is on until 07:00"); }, fetchTag: async () => { throw new Error("must not fetch"); } });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(calls).toEqual([]);
    expect(states.at(-1)).toMatchObject({ phase: "failed", error: "sleep mode is on until 07:00" });
  });

  test("never a downgrade: a build newer than the release does nothing and says so", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ current: "3.0.0" });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(calls).toEqual(["ready"]); // nothing installed, no host restart, nothing dropped
    expect(states.at(-1)).toMatchObject({ phase: "done" });
    expect(states.at(-1)?.step).toContain("is newer than the latest release 2.0.0");
  });

  test("never a downgrade: an installed binary ahead of the release is left alone", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ liveAhead: async (latest) => `installed 3.0.0 is newer than the latest release ${latest}` });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(calls).toEqual(["ready"]);
    expect(states.at(-1)?.step).toBe("installed 3.0.0 is newer than the latest release 2.0.0; nothing to do");
  });

  test("a release that is not a plain version does nothing", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ fetchTag: async () => "v2.0.0-rc1" });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(calls).toEqual(["ready"]);
    expect(states.at(-1)?.step).toContain("not a plain version");
  });

  test("already on the latest: done, nothing installed", async () => {
    const { p, states } = recorder();
    const { deps, calls } = fakes({ current: "2.0.0" });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(0);
    expect(calls).toEqual(["ready"]);
    expect(states.at(-1)).toMatchObject({ phase: "done", step: "Already up to date (2.0.0)" });
  });
});

// The stand-in releases are #!/bin/sh scripts, which Windows cannot run.
const shRelease = posixOnly("#!/bin/sh stand-in releases").test;
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
let files: Record<string, string> = {};
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (files[new URL(req.url).pathname] === undefined ? new Response("nope", { status: 404 }) : new Response(files[new URL(req.url).pathname])) });
afterAll(() => server.stop(true));
const REPO = "test-owner/claude-manager"; // test-only
const base = `http://127.0.0.1:${server.port}`;
const src: ReleaseSource = { repo: REPO, api: base, download: base };
const publish = (sums: string) => void (files = { [`/${REPO}/releases/download/${TAG}/${ASSET}`]: NEW_BIN, [`/${REPO}/releases/download/${TAG}/SHA256SUMS`]: sums });

describe("the real download behind the helper", () => {
  shRelease("a SHA mismatch aborts the run before the swap: the binary is unchanged and no .prev is left", async () => {
    publish(`${"0".repeat(64)}  ${ASSET}\n`);
    const { p, states } = recorder();
    const { deps, calls } = fakes({ install: (tag, ui) => installRelease(tag, target, ASSET, src, ui, { keepPrevious: true }) });
    expect(await runUpdateHelper(p, { awaitDashboard: true }, deps)).toBe(1);
    expect(readFileSync(target, "utf8")).toBe("OLD");
    expect(existsSync(previousPath(target))).toBe(false);
    expect(calls).toEqual(["ready"]); // finish and restore never ran
    expect(states.at(-1)?.phase).toBe("failed");
    expect(states.at(-1)?.error).toContain("checksum mismatch");
  });

  shRelease("a good release is swapped in and the old binary waits at .prev; restorePrevious puts it back", async () => {
    publish(`${sha(NEW_BIN)}  ${ASSET}\n`);
    await installRelease(TAG, target, ASSET, src, undefined, { keepPrevious: true });
    expect(readFileSync(target, "utf8")).toBe(NEW_BIN);
    expect(readFileSync(previousPath(target), "utf8")).toBe("OLD");
    expectMode(previousPath(target), 0o755);
    const runs: string[][] = [];
    const order: string[] = [];
    await restorePrevious(target, { stopped: async () => false, resetFailed: async () => void order.push("reset"),run: async (argv) => (order.push("run"), runs.push(argv), { code: 0, stdout: "" }) });
    expect(readFileSync(target, "utf8")).toBe("OLD");
    expect(order).toEqual(["reset", "run"]); // the start-limit is cleared before the old binary restarts the service
    expect(runs).toEqual([[target, "update", "--finish"]]); // the old binary has no --no-dashboard and must restart the service
  });
});

describe("the start limit", () => {
  test("a reset that fails is logged and the run goes on; the real helper uses the systemd reset", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const { p } = recorder();
    expect(await runUpdateHelper(p, { awaitDashboard: true }, fakes({ resetFailed: async () => { throw new Error("no bus"); } }).deps)).toBe(0);
    expect(log.mock.calls.at(-1)![0]).toContain("no bus");
    log.mockRestore();
    expect(helperDeps(target, "http://127.0.0.1:1").resetFailed).toBe(resetSystemdFailed);
    expect(backDeps(target, FROM, { assertReady: async () => {}, answers: async () => true, health: async () => null }).resetFailed).toBe(resetSystemdFailed);
  });
});

describe("a dashboard on another port", () => {
  useTempHome();
  const register = (pid: number, port: number, version: string, startedAt: number) => {
    mkdirSync(dashboardsDir(), { recursive: true });
    writeFileSync(join(dashboardsDir(), `${pid}.json`), JSON.stringify({ pid, port, version, startedAt: new Date(startedAt).toISOString(), agentSession: null }));
  };
  const GONE = "http://127.0.0.1:1"; // test-only: nothing listens there
  const serve = () => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true, version: "2.0.0", checks: [] }) });

  test("is found through the registry, and its health is asked there", async () => {
    const server = serve();
    try {
      const deps = helperDeps(target, GONE);
      expect(await deps.answers("2.0.0")).toBe(false);
      register(process.pid, server.port!, "2.0.0", Date.now());
      expect(await deps.answers("2.0.0")).toBe(true);
      expect(await deps.health()).toEqual({ ok: true, version: "2.0.0", checks: [] });
    } finally {
      await server.stop(true);
    }
  });

  test("one from before the run, or of another version, is not taken", async () => {
    const server = serve();
    try {
      const deps = helperDeps(target, GONE);
      register(process.pid, server.port!, "2.0.0", Date.now() - 60_000); // started by hand, earlier
      register(process.ppid, server.port!, "1.5.0", Date.now());
      expect(await deps.answers("2.0.0")).toBe(false);
      expect(await deps.health()).toBeNull();
    } finally {
      await server.stop(true);
    }
  });
});

describe("update.rollback", () => {
  test("finishIn passes --no-dashboard and --no-link, returns the output, and fails with the exit code", async () => {
    const seen: string[][] = [];
    const ok: RunFinish = async (argv) => (seen.push(argv), { code: 0, stdout: "out" });
    expect(await finishIn(target, { noLink: true, dashboard: false }, ok)).toBe("out");
    expect(seen[0]).toEqual([target, "update", "--finish", "--no-link", "--no-dashboard"]);
    await expect(finishIn(target, {}, async () => ({ code: 4, stdout: "" }))).rejects.toThrow("going live failed (exit 4)");
  });

  test("restorePrevious without a kept binary refuses and changes nothing", async () => {
    await expect(restorePrevious(target, { stopped: async () => false, resetFailed: async () => {},run: async () => ({ code: 0, stdout: "" }) })).rejects.toThrow("the old binary");
    expect(readFileSync(target, "utf8")).toBe("OLD");
  });

  test("keepPrevious copies the binary next to it", () => {
    keepPrevious(target);
    expect(readFileSync(previousPath(target), "utf8")).toBe("OLD");
  });
});
