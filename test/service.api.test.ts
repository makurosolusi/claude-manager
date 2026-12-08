import { describe, expect, test } from "bun:test";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { makeServiceModule } from "../src/server/service.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import type { ServiceDeps } from "../src/service/service.manager.ts";
import { fakeDeps, LAUNCHCTL_RUNNING, seedLiveBinary } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const db = undefined as never; // the module never touches the database
const KEYS = ["installed", "logPath", "platform", "running", "supported", "unitPath"];

function mod(deps: ServiceDeps) {
  const exits: number[] = [];
  return { exits, m: makeServiceModule(() => deps, (c) => void exits.push(c)) };
}
const post = (m: ReturnType<typeof mod>["m"], op: string, session = RW) =>
  m.write(new Request(`${BASE}/api/service/${op}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" }), db, `/api/service/${op}`, session, PORT);

describe("/api/service", () => {
  test("is registered; only the three POSTs are writes", () => {
    expect(API_MODULES.some((x) => x.matches("/api/service"))).toBe(true);
    expect(isWriteRoute("POST", "/api/service/install")).toBe(true);
    expect(isWriteRoute("POST", "/api/service/start")).toBe(false);
    expect(isWriteRoute("POST", "/api/service")).toBe(false);
  });

  test("GET returns the status shape", async () => {
    const { m } = mod(fakeDeps().deps);
    const res = (await m.read(db, new URL(`${BASE}/api/service`)))!;
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json()).sort()).toEqual(KEYS);
  });

  test("an unsupported platform reports supported:false with a message; install is a 400", async () => {
    const { m } = mod(fakeDeps({ platform: "freebsd" }).deps);
    const body = await (await m.read(db, new URL(`${BASE}/api/service`)))!.json();
    expect(body).toMatchObject({ supported: false, installed: false, running: false });
    expect(body.message).toContain("not supported on freebsd");
    const res = await post(m, "install");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("not supported on freebsd");
  });

  test("read-only mode refuses every write with 403", async () => {
    const { deps, fake } = fakeDeps();
    const { m } = mod(deps);
    for (const op of ["install", "uninstall", "restart"]) expect((await post(m, op, RO)).status).toBe(403);
    expect(fake.calls).toEqual([]);
  });

  test("install, restart, uninstall answer the status shape", async () => {
    seedLiveBinary();
    const { m } = mod(fakeDeps().deps);
    const inst = await post(m, "install");
    expect(inst.status).toBe(200);
    expect(await inst.json()).toMatchObject({ installed: true });
    expect((await post(m, "restart")).status).toBe(200);
    expect(await (await post(m, "uninstall")).json()).toMatchObject({ installed: false, running: false });
  });

  test("restart of an uninstalled service is a 404 with an error", async () => {
    const res = await post(mod(fakeDeps().deps).m, "restart");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("not installed");
  });

  test("install from a dashboard started by hand is a 409", async () => {
    seedLiveBinary();
    const res = await post(mod(fakeDeps({ portBusy: async () => true }).deps).m, "install");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("started by hand");
  });

  test("restart under the supervisor answers first, then exits 75", async () => {
    const { deps, fake } = fakeDeps({ supervised: true, status: { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" } });
    const { m, exits } = mod(deps);
    const res = await post(m, "restart");
    expect(res.status).toBe(200);
    expect(exits).toEqual([]);
    await Bun.sleep(400);
    expect(exits).toEqual([75]);
    expect(fake.calls.every((c) => c.includes(" print "))).toBe(true); // no launchctl call: the exit is the restart
  });
});
