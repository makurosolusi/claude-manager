import { describe, expect, test } from "bun:test";
import { allowlists, checkAccess, markActor } from "../src/server/access.guard.ts";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { makeUpdateRunModule, type UpdateRunEnv } from "../src/server/update.run.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { FINAL_PHASES, type UpdateRunState } from "../src/update/update.progress.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { SUPERVISED_ENV } from "../src/service/service.units.ts";
import { helperEnv, probeUrlFor, type RunDeps, startUpdateRun, UPDATE_EXIT_CODE } from "../src/update/update.run.ts";

import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757; // test-only
const TUNNEL_PORT = 5858; // test-only: the laptop's end of the owner's ssh tunnel
const TOKEN = "t".repeat(64); // test-only token
const db = undefined as never; // the module never touches the database
const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "192.168.1.5", PORT); // a LAN bind: a paired phone can reach it
const session: WriteSession = { readOnly: false, token: TOKEN, access };

interface Fake { deps: RunDeps; exits: number[]; marks: (string | null)[]; spawned: string[][]; state: { current: UpdateRunState | null }; tick: () => void; stopped: () => boolean }

/** A RunDeps whose helper never runs: the test plays the helper by setting `state.current` and calling `tick`. */
function fake(over: Partial<RunDeps> = {}): Fake {
  const f = { exits: [] as number[], marks: [] as (string | null)[], spawned: [] as string[][], state: { current: null as UpdateRunState | null }, ticks: [] as (() => void)[], stop: false };
  const deps: RunDeps = {
    installable: async () => ({ ok: true }),
    lockHeld: async () => false,
    spawn: async (argv) => (f.spawned.push(argv), 4242),
    read: () => f.state.current,
    write: (s) => void (f.state.current = s),
    alive: () => true,
    supervised: true,
    exit: (c) => void f.exits.push(c),
    markByHand: (h) => void f.marks.push(h),
    every: (fn) => (f.ticks.push(fn), () => void (f.stop = true)),
    execPath: "/opt/cm/claude-manager",
    ...over,
  };
  // A stopped watcher is not called again, like a cleared interval.
  const tick = () => { if (!f.stop) f.ticks.forEach((t) => t()); };
  return { deps, exits: f.exits, marks: f.marks, spawned: f.spawned, state: f.state, tick, stopped: () => f.stop };
}

const setPhase = (f: Fake, phase: UpdateRunState["phase"], extra: Partial<UpdateRunState> = {}) => void (f.state.current = { ...f.state.current!, phase, ...extra });
const env = (f: Fake, latest: string | null = null): UpdateRunEnv => ({ run: () => f.deps, openShells: () => 2, latest: async () => latest });

const post = (m: ReturnType<typeof makeUpdateRunModule>, req: Request) => m.write(req, db, "/api/update/run", session, PORT);
const postReq = (origin: string, host: string, headers: Record<string, string> = {}) =>
  new Request(`http://${host}/api/update/run`, { method: "POST", headers: { host, origin, "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, body: "{}" });
const local = () => postReq(`http://127.0.0.1:${PORT}`, `127.0.0.1:${PORT}`);

describe("POST /api/update/run: who may press Update", () => {
  test("is registered; only the POST is a write", () => {
    expect(API_MODULES.some((m) => m.matches("/api/update/run"))).toBe(true);
    expect(isWriteRoute("POST", "/api/update/run")).toBe(true);
    expect(isWriteRoute("GET", "/api/update/run")).toBe(false);
  });

  test("the owner's page on this computer starts it: 202 and the helper is spawned", async () => {
    const f = fake();
    const res = await post(makeUpdateRunModule(() => env(f)), local());
    expect(res.status).toBe(202);
    expect((await res.json()).run).toMatchObject({ phase: "starting", pid: 4242 });
    expect(f.spawned).toHaveLength(1);
  });

  test("the owner's ssh tunnel counts as this computer", async () => {
    const f = fake();
    const req = postReq(`http://localhost:${TUNNEL_PORT}`, `localhost:${TUNNEL_PORT}`);
    checkAccess(req, "127.0.0.1", access, () => false); // the access gate records the loopback peer
    const res = await post(makeUpdateRunModule(() => env(f)), req);
    expect(res.status).toBe(202);
    expect(f.spawned).toHaveLength(1);
  });

  test("a paired device on the LAN is refused", async () => {
    const f = fake();
    const host = `192.168.1.5:${PORT}`;
    const req = postReq(`http://${host}`, host);
    checkAccess(req, "192.168.1.30", access, () => true); // paired phone
    const res = await post(makeUpdateRunModule(() => env(f)), req);
    expect(res.status).toBe(403);
    expect(f.spawned).toHaveLength(0);
  });

  test("a proxied request (a proxy header on a loopback peer) is refused", async () => {
    const f = fake();
    const req = postReq(`http://localhost:${TUNNEL_PORT}`, `localhost:${TUNNEL_PORT}`, { "x-forwarded-for": "203.0.113.9" });
    checkAccess(req, "127.0.0.1", access, () => false);
    expect((await post(makeUpdateRunModule(() => env(f)), req)).status).toBe(403);
    expect(f.spawned).toHaveLength(0);
  });

  test("an agent (a manager's own in-process call) is refused", async () => {
    const f = fake();
    const req = local();
    markActor(req, "manager:abc");
    const res = await post(makeUpdateRunModule(() => env(f)), req);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("agent may not update");
    expect(f.spawned).toHaveLength(0);
  });

  test("read-only dashboard and a missing token are refused before anything runs", async () => {
    const f = fake();
    const m = makeUpdateRunModule(() => env(f));
    expect((await m.write(local(), db, "/api/update/run", { readOnly: true, token: null }, PORT)).status).toBe(403);
    expect((await post(m, postReq(`http://127.0.0.1:${PORT}`, `127.0.0.1:${PORT}`, { "x-cm-token": "wrong" }))).status).toBe(403);
    expect(f.spawned).toHaveLength(0);
  });

  test("409 while a run is active, and 409 with the reason when this copy can't be updated", async () => {
    const f = fake();
    const m = makeUpdateRunModule(() => env(f));
    expect((await post(m, local())).status).toBe(202);
    const again = await post(m, local());
    expect(again.status).toBe(409);
    expect((await again.json()).error).toContain("already running");
    const blocked = fake({ installable: async () => ({ ok: false, why: "This claude-manager came with the claude-manager app" }) });
    const res = await post(makeUpdateRunModule(() => env(blocked)), local());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("came with the claude-manager app");
    expect(blocked.spawned).toHaveLength(0);
  });

  test("two simultaneous POSTs: exactly one helper is spawned and the other gets 409 naming the files to clear", async () => {
    const f = fake({ installable: async () => { await Bun.sleep(10); return { ok: true }; } }); // an await before the checks, like the real ones
    const m = makeUpdateRunModule(() => env(f));
    const [a, b] = await Promise.all([post(m, local()), post(m, local())]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(f.spawned).toHaveLength(1);
    const error = (await (a.status === 409 ? a : b).json()).error as string;
    expect(error).toContain("update-run.json");
    expect(error).toContain("update.lock");
    expect(error).toContain("delete both files");
  });

  test("a second POST while the helper is still being started (seconds on Windows) gets 409, no second helper", async () => {
    let started = (_pid: number) => {};
    const spawns: string[][] = [];
    const f = fake({ spawn: (argv) => (spawns.push(argv), new Promise<number>((r) => (started = r))) });
    const m = makeUpdateRunModule(() => env(f));
    const first = post(m, local());
    while (!spawns.length) await Bun.sleep(1);
    expect((await post(m, local())).status).toBe(409);
    started(4242);
    expect((await first).status).toBe(202);
    expect(spawns).toHaveLength(1);
  });

  test("a live lock held by another update (terminal) is a 409 too", async () => {
    const f = fake({ lockHeld: async () => true });
    const res = await post(makeUpdateRunModule(() => env(f)), local());
    expect(res.status).toBe(409);
    expect(f.spawned).toHaveLength(0);
  });

  test("the helper's environment lacks the chat marker and the supervised marker", () => {
    const env = helperEnv({ PATH: "/bin", [HOST_SESSION_ENV]: "chat1", [SUPERVISED_ENV]: "1" });
    expect(env).toEqual({ PATH: "/bin" });
  });

  test("a finished run does not block the next one", async () => {
    const f = fake();
    const m = makeUpdateRunModule(() => env(f));
    await post(m, local());
    setPhase(f, "rolled-back");
    expect((await post(m, local())).status).toBe(202);
  });

  test("GET reports the run, supervised and the open terminals; a helper that died is failed", async () => {
    const f = fake({ alive: () => false });
    const m = makeUpdateRunModule(() => env(f));
    expect(await (await m.read(db, new URL("http://x/api/update/run")))!.json()).toEqual({ run: null, supervised: true, openShells: 2 });
    f.state.current = { phase: "downloading", step: "x", done: 1, total: 2, from: "1.0.0", to: "2.0.0", pid: 9, supervised: true };
    const body = await (await m.read(db, new URL("http://x/api/update/run")))!.json();
    expect(body.run).toMatchObject({ phase: "failed", to: "2.0.0" });
    expect(body.run.error).toContain("stopped unexpectedly");
  });
});

describe("startUpdateRun watching the helper", () => {
  test("`ready` makes a supervised dashboard exit with 75, once", async () => {
    const f = fake();
    await startUpdateRun("http://127.0.0.1:5757", f.deps);
    expect(f.spawned[0]).toEqual(["/opt/cm/claude-manager", "update", "--progress-file", expect.stringContaining("update-run.json"), "--await-dashboard", "--probe-url", "http://127.0.0.1:5757"]);
    setPhase(f, "downloading");
    f.tick();
    expect(f.exits).toEqual([]);
    setPhase(f, "ready");
    f.tick();
    f.tick();
    await Bun.sleep(400);
    expect(f.exits).toEqual([UPDATE_EXIT_CODE]);
    expect(f.stopped()).toBe(true);
  });

  test("what the helper wrote before its pid was known here stands: its `ready` is not lost", async () => {
    const early: UpdateRunState = { phase: "ready", step: "Ready", done: 1, total: 1, from: "1.0.0", to: "2.0.0", pid: 4242, supervised: true };
    const f = fake({ spawn: async () => ((f.state.current = early), 4242) });
    expect(await startUpdateRun("http://127.0.0.1:5757", f.deps)).toEqual(early);
    f.tick();
    await Bun.sleep(400);
    expect(f.exits).toEqual([UPDATE_EXIT_CODE]);
  });

  test("an earlier run's state under the same, reused pid is replaced", async () => {
    const f = fake();
    f.state.current = { phase: "failed", step: "x", done: 0, total: null, from: "1.0.0", to: null, pid: 4242, supervised: true };
    expect((await startUpdateRun("http://127.0.0.1:5757", f.deps)).phase).toBe("starting");
    expect(f.state.current.phase).toBe("starting");
  });

  test("a dashboard started by hand never exits; the helper is not told to await it, and the Update ready card is marked when done", async () => {
    const f = fake({ supervised: false });
    await startUpdateRun("http://127.0.0.1:5757", f.deps);
    expect(f.spawned[0]).not.toContain("--await-dashboard");
    setPhase(f, "ready");
    f.tick();
    setPhase(f, "done-by-hand", { hostLine: "Restarted in 1.0 s" });
    f.tick();
    await Bun.sleep(400);
    expect(f.exits).toEqual([]);
    expect(f.marks).toEqual(["Restarted in 1.0 s"]);
  });

  test("a failed or rolled-back run stops watching without exiting", async () => {
    for (const phase of FINAL_PHASES.filter((p) => p !== "done-by-hand")) {
      const f = fake();
      await startUpdateRun("http://127.0.0.1:5757", f.deps);
      setPhase(f, phase);
      f.tick();
      await Bun.sleep(5);
      expect(f.exits).toEqual([]);
      expect(f.stopped()).toBe(true);
    }
  });
});

describe("probeUrlFor", () => {
  test("loopback and wildcard binds are probed on 127.0.0.1; a single LAN address on that address", () => {
    expect(probeUrlFor(undefined, 5757)).toBe("http://127.0.0.1:5757");
    expect(probeUrlFor("127.0.0.1", 5757)).toBe("http://127.0.0.1:5757");
    expect(probeUrlFor("0.0.0.0", 5757)).toBe("http://127.0.0.1:5757");
    expect(probeUrlFor("::", 5757)).toBe("http://127.0.0.1:5757");
    expect(probeUrlFor("192.168.1.5", 5757)).toBe("http://192.168.1.5:5757");
    expect(probeUrlFor("fd00::5", 5757)).toBe("http://[fd00::5]:5757");
  });
});
