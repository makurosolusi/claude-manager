import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { markActor } from "../src/server/access.guard.ts";
import type { RestartReport } from "../src/host/host.handoff.types.ts";
import { clearRestarting, markRestarting, writeLastRestart } from "../src/host/host.restart.files.ts";
import { markDashboardUpdate } from "../src/server/dashboard.update.ts";
import { gapDeps, resetRestartStatus, RESTART_SEND_WAIT_MS, restartDeps, restartView, waitRestartedHost } from "../src/server/host.restart.api.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { withHost } from "../src/server/managers.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { HANDLERS, HOST, ID, LOOP, TOKEN, UUID, call, calls, h, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// POST /api/managers/host/restart: the owner's page on this computer only, answered 202 at once, never two restarts at once,
// with no busy gate (chats keep running). GET carries the report, the in-flight marker and a waiting dashboard update.

useTempHome();
useManagersApi();

const PATH = "/api/managers/host/restart";
const PHONE = "http://192.168.1.20:5757"; // test-only paired-phone origin
const real = restartDeps.restart;
const realGap = { ...gapDeps };
type Outcome = { pid: number; report?: RestartReport };
let runs = 0;
let finish: (o: Outcome) => void = () => {};
let fail: (e: Error) => void = () => {};
const report = (o: Partial<RestartReport> = {}): RestartReport => ({ ms: 2400, reattached: 5, resumed: 1, cut: 0, workLost: 0, ...o });

beforeEach(() => {
  runs = 0;
  resetRestartStatus();
  restartDeps.restart = () => { runs++; return new Promise<Outcome>((res, rej) => { finish = res; fail = rej; }); };
});
afterEach(() => { restartDeps.restart = real; Object.assign(gapDeps, realGap); clearRestarting(); });

describe("no busy gate", () => {
  test("a restart starts at once whatever the chats are doing; a leftover force flag changes nothing", async () => {
    expect((await call(req("POST", PATH, {}))).status).toBe(202);
    finish({ pid: 1, report: report() });
    await Bun.sleep(0);
    expect((await call(req("POST", PATH, { force: true }))).status).toBe(202);
    expect(runs).toBe(2);
  });
});

describe("who may restart", () => {
  test("read-only and a foreign origin are refused by the write guard; nothing restarts", async () => {
    expect((await call(req("POST", PATH, {}), { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    expect((await call(req("POST", PATH, {}, { origin: "http://evil.example" }))).status).toBe(403);
    expect(runs).toBe(0);
  });

  test("a remote caller (proxied, or a paired phone's origin) gets 403 local-only", async () => {
    const proxied = await call(req("POST", PATH, {}, { "x-forwarded-for": "203.0.113.9" }));
    expect(proxied).toMatchObject({ status: 401, body: { error: "pair this device first" } }); // the access gate refuses it before the route
    const phoneSession: WriteSession = { ...LOOP, access: { ...LOOP.access!, origins: [PHONE] } };
    const phone = await call(req("POST", PATH, {}, { origin: PHONE }), phoneSession);
    expect(phone).toMatchObject({ status: 403, body: { code: "local-only" } });
    expect(runs).toBe(0);
  });

  test("an agent (a host chat calling in-process) gets 403: the restart would stop its own chat", async () => {
    const r = new Request(`http://${HOST}${PATH}`, { method: "POST", headers: { host: HOST, origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
    markActor(r, "manager:abc");
    const res = await call(r);
    expect(res.status).toBe(403);
    expect(String(res.body.error)).toContain("An agent may not restart the engine");
    expect(runs).toBe(0);
  });
});

describe("restart flow", () => {
  test("202 at once, a second POST while it runs starts no second host, GET reports done with the new pid", async () => {
    const first = await call(req("POST", PATH, {}));
    expect(first).toMatchObject({ status: 202, body: { state: "restarting" } });
    const again = await call(req("POST", PATH, {}));
    expect(again).toMatchObject({ status: 202, body: { state: "restarting", at: first.body.at } });
    expect(runs).toBe(1);
    expect((await call(req("GET", PATH))).body).toMatchObject({ state: "restarting" });
    finish({ pid: 4321, report: report() });
    await Bun.sleep(0);
    expect((await call(req("GET", PATH))).body).toMatchObject({ state: "done", pid: 4321, report: report(), line: "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0" });
  });

  test("work lost is reported as measured; a host that was not running is started, with no report", async () => {
    await call(req("POST", PATH, {}));
    finish({ pid: 8, report: report({ cut: 1, workLost: 2 }) });
    await Bun.sleep(0);
    expect(String((await call(req("GET", PATH))).body.line)).toEndWith("work lost 2");
    await call(req("POST", PATH, {}));
    finish({ pid: 9 });
    await Bun.sleep(0);
    const body = (await call(req("GET", PATH))).body;
    expect(body).toMatchObject({ state: "done", pid: 9 });
    expect(body.report).toBeUndefined();
  });

  test("a failed restart is reported with its reason, and a new POST may try again", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    await call(req("POST", PATH, {}));
    fail(new Error("host pid 77 is still stopping"));
    await Bun.sleep(0);
    err.mockRestore();
    expect((await call(req("GET", PATH))).body).toMatchObject({ state: "failed", error: "host pid 77 is still stopping" });
    expect((await call(req("POST", PATH, {}))).status).toBe(202);
    expect(runs).toBe(2);
  });

  test("the default restart goes through restartHostReport, starting the host only when none ran", async () => {
    const mod = await import("../src/host/host.restart.ts");
    const ensure = await import("../src/host/host.ensure.ts");
    const restart = spyOn(mod, "restartHostReport").mockResolvedValue({ pid: 99, report: report() });
    const start = spyOn(ensure, "ensureHost").mockResolvedValue({ started: true, pid: 5 });
    try {
      expect(await real()).toEqual({ pid: 99, report: report() });
      expect(start).not.toHaveBeenCalled();
      restart.mockResolvedValue(null);
      expect(await real()).toEqual({ pid: 5 });
    } finally {
      restart.mockRestore();
      start.mockRestore();
    }
  });
});

describe("restart view", () => {
  test("GET shows a restart in flight (the marker, also from the CLI), the open terminals and a waiting dashboard update", async () => {
    const idle = (await call(req("GET", PATH))).body;
    expect(idle).toMatchObject({ state: "idle", hostRestarting: false, openShells: 0, update: null });
    markRestarting();
    markDashboardUpdate("Restarted in 1.0 s · 2 kept running · 0 resumed · work lost 0");
    const busy = (await call(req("GET", PATH))).body;
    expect(busy).toMatchObject({ hostRestarting: true, update: { hostLine: "Restarted in 1.0 s · 2 kept running · 0 resumed · work lost 0" } });
  });

  test("a restart run from the terminal (its saved report) is served by GET with its line; an older one never hides a newer dashboard restart", async () => {
    writeLastRestart({ at: "2026-12-14T08:00:00.000Z", pid: 4321, report: report() }); // what `host restart` writes
    expect((await call(req("GET", PATH))).body).toMatchObject({ state: "done", pid: 4321, report: report(), line: "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0" });
    const v = restartView({ restarting: () => false, openShells: () => 0, supervised: () => true, update: () => null, last: () => ({ at: "2026-12-14T08:00:00.000Z", pid: 1, report: report({ workLost: 1 }) }) });
    expect(v).toMatchObject({ state: "done", pid: 1, line: "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 1" });
  });

  test("the live parts come from their sources", () => {
    const v = restartView({ restarting: () => true, openShells: () => 3, supervised: () => true, update: () => null, last: () => null });
    expect(v).toMatchObject({ state: "idle", hostRestarting: true, openShells: 3, supervised: true, update: null });
  });
});

describe("a message send that hits a restart", () => {
  const down = () => new HostDownError("claude-manager host is not running", { cause: Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  // test-only clock: each sleep moves it on, so the 15 s wait runs at once.
  const clock = () => {
    let t = 0;
    Object.assign(gapDeps, { now: () => t, sleep: async (ms: number) => void (t += ms) });
  };

  test("no restart in flight: no wait, no ping", async () => {
    let pings = 0;
    Object.assign(gapDeps, { restarting: () => false, ping: async () => (pings++, true) });
    expect(await waitRestartedHost()).toBe(false);
    expect(pings).toBe(0);
  });

  test("waits for the new host's ping, then true; no host within 15 s is false", async () => {
    clock();
    let pings = 0;
    Object.assign(gapDeps, { restarting: () => true, ping: async () => ++pings >= 3 });
    expect(await waitRestartedHost()).toBe(true);
    expect(pings).toBe(3);
    clock();
    pings = 0;
    Object.assign(gapDeps, { ping: async () => (pings++, false) });
    expect(await waitRestartedHost()).toBe(false);
    expect(pings).toBeGreaterThan(1);
    expect(pings).toBeLessThanOrEqual(RESTART_SEND_WAIT_MS / 250 + 1);
  });

  test("withHost resends once after the restart, without starting a host; outside a restart a send does not start one", async () => {
    clock();
    Object.assign(gapDeps, { restarting: () => true, ping: async () => true });
    let sends = 0;
    let ensured = 0;
    const ensure = async () => (ensured++, { started: true, pid: 1 });
    expect(await withHost(async () => (++sends === 1 ? Promise.reject(down()) : "sent"), ensure, false)).toBe("sent");
    expect([sends, ensured]).toEqual([2, 0]);
    Object.assign(gapDeps, { restarting: () => false });
    sends = 0;
    await expect(withHost(async () => (sends++, Promise.reject(down())), ensure, false)).rejects.toThrow("not running");
    expect([sends, ensured]).toEqual([1, 0]);
  });

  test("POST /:id/messages during a restart reaches the new host once, with the same uuid", async () => {
    h.host?.stop();
    h.host = null;
    clock();
    Object.assign(gapDeps, { restarting: () => true, ping: async () => ((h.host ??= serveHost({ handlers: HANDLERS, log: () => {} })), true) });
    const res = await call(req("POST", `/api/managers/${ID}/messages`, { text: "hi", uuid: UUID }));
    expect(res.status).toBe(202);
    const sends = calls.filter((c) => c.verb === "send");
    expect(sends.length).toBe(1);
    expect(sends[0]!.args).toMatchObject({ uuid: UUID });
  });
});
