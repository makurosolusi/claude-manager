import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { markActor } from "../src/server/access.guard.ts";
import { resetRestartStatus, restartDeps } from "../src/server/host.restart.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { HOST, LOOP, TOKEN, call, req, useManagersApi } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// POST /api/managers/host/restart: the owner's page on this computer only, answered 202 at once, never two restarts at once.

useTempHome();
useManagersApi();

const PATH = "/api/managers/host/restart";
const PHONE = "http://192.168.1.20:5757"; // test-only paired-phone origin
const real = restartDeps.restart;
const realBusy = restartDeps.busy;
let runs = 0;
let finish: (pid: number) => void = () => {};
let fail: (e: Error) => void = () => {};

beforeEach(() => {
  runs = 0;
  resetRestartStatus();
  restartDeps.busy = async () => [];
  restartDeps.restart = () => { runs++; return new Promise<number>((res, rej) => { finish = res; fail = rej; }); };
});
afterEach(() => { restartDeps.restart = real; restartDeps.busy = realBusy; });

describe("busy chats", () => {
  const busy = [{ id: "7f3a0000-0000-0000-0000-000000000000", name: "Fix login", workers: ["coder"] }];

  test("409 busy naming the chats, nothing restarts; force restarts anyway", async () => {
    restartDeps.busy = async () => busy;
    const refused = await call(req("POST", PATH, {}));
    expect(refused).toMatchObject({ status: 409, body: { code: "busy", chats: busy } });
    expect(String(refused.body.error)).toContain('"Fix login" (workers: coder)');
    expect(runs).toBe(0);
    expect((await call(req("POST", PATH, { force: true }))).status).toBe(202);
    expect(runs).toBe(1);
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
    expect(proxied).toMatchObject({ status: 403, body: { code: "local-only" } });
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
    finish(4321);
    await Bun.sleep(0);
    expect((await call(req("GET", PATH))).body).toMatchObject({ state: "done", pid: 4321 });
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

  test("the default restart goes through restartHost, starting the host only when none ran", async () => {
    const mod = await import("../src/host/host.restart.ts");
    const ensure = await import("../src/host/host.ensure.ts");
    const restart = spyOn(mod, "restartHost").mockResolvedValue(99);
    const start = spyOn(ensure, "ensureHost").mockResolvedValue({ started: true, pid: 5 });
    try {
      expect(await real()).toBe(99);
      expect(start).not.toHaveBeenCalled();
      restart.mockResolvedValue(null);
      expect(await real()).toBe(5);
    } finally {
      restart.mockRestore();
      start.mockRestore();
    }
  });
});
