import { describe, expect, test } from "bun:test";
import { allowlists, checkAccess, markActor } from "../src/server/access.guard.ts";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { armPending, BIND_COOLDOWN_MS, readPending, writePending, type Bind } from "../src/server/dashboard.bind.pending.ts";
import { makeRebindModule, type RebindEnv } from "../src/server/dashboard.rebind.api.ts";
import { RESTART_EXIT_CODE } from "../src/service/service.units.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757; // test-only
const TUNNEL_PORT = 5959; // test-only: the laptop's end of the owner's ssh tunnel
const TOKEN ="t".repeat(64); // test-only token
const db = undefined as never; // the module never touches the database
const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT);
const session: WriteSession = { readOnly: false, token: TOKEN, access };
const NEXT: Bind = { host: "127.0.0.1", port: 5858 }; // test-only

function fake(over: Partial<RebindEnv> = {}) {
  const exits: number[] = [];
  const env: RebindEnv = { supervised: () => true, saved: async () => NEXT, exit: (c) => void exits.push(c), ...over };
  return { module: makeRebindModule(() => env), exits };
}

const req = (path: string, body: unknown, host = `127.0.0.1:${PORT}`, origin = `http://${host}`) =>
  new Request(`http://${host}${path}`, { method: "POST", headers: { host, origin, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
const rebind = (m: ReturnType<typeof makeRebindModule>, r: Request) => m.write(r, db, new URL(r.url).pathname, session, PORT);

describe("POST /api/dashboard/rebind", () => {
  test("is registered; both POSTs are write routes", () => {
    expect(API_MODULES.some((m) => m.matches("/api/dashboard/rebind"))).toBe(true);
    expect(isWriteRoute("POST", "/api/dashboard/rebind")).toBe(true);
    expect(isWriteRoute("POST", "/api/dashboard/rebind/confirm")).toBe(true);
    expect(isWriteRoute("GET", "/api/dashboard/rebind")).toBe(false);
  });

  test("arms the change, answers the new URLs and exits 75 after the answer", async () => {
    const { module, exits } = fake();
    const res = await rebind(module, req("/api/dashboard/rebind", {}));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ urls: ["http://127.0.0.1:5858"], confirmWithinMs: 30_000 });
    expect(readPending()).toMatchObject({ previous: { host: "127.0.0.1", port: PORT }, next: NEXT });
    expect(exits).toEqual([]); // the answer goes first
    await Bun.sleep(400);
    expect(exits).toEqual([RESTART_EXIT_CODE]);
  });

  test("409 when the dashboard was started by hand, and nothing is armed", async () => {
    const { module, exits } = fake({ supervised: () => false });
    const res = await rebind(module, req("/api/dashboard/rebind", {}));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("started by hand");
    expect(readPending()).toBeNull();
    await Bun.sleep(400);
    expect(exits).toEqual([]);
  });

  test("409 when the saved values are the running ones, or a change already waits", async () => {
    const same = fake({ saved: async () => ({ host: "127.0.0.1", port: PORT }) });
    expect((await rebind(same.module, req("/api/dashboard/rebind", {}))).status).toBe(409);
    armPending({ host: "127.0.0.1", port: PORT }, NEXT);
    const { module } = fake();
    const res = await rebind(module, req("/api/dashboard/rebind", {}));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("already waiting");
  });

  test("the owner's ssh tunnel may apply", async () => {
    const { module, exits } = fake();
    const host = `localhost:${TUNNEL_PORT}`;
    const r = req("/api/dashboard/rebind", {}, host);
    checkAccess(r, "127.0.0.1", access, () => false); // the access gate records the loopback peer
    const res = await rebind(module, r);
    expect(res.status).toBe(202);
    expect(readPending()).not.toBeNull();
    await Bun.sleep(400);
    expect(exits).toEqual([RESTART_EXIT_CODE]);
  });

  test("after a revert a new change is refused for 5 minutes, saying when to retry", async () => {
    const { module, exits } = fake();
    const p = armPending({ host: "127.0.0.1", port: PORT }, NEXT);
    writePending({ ...p, result: "reverted", reason: "not confirmed", at: Date.now() - 60_000 });
    const res = await rebind(module, req("/api/dashboard/rebind", {}));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("cooldown");
    expect(body.error).toContain("Try again in 4 min");
    expect(readPending()?.result).toBe("reverted"); // nothing new armed
    await Bun.sleep(400);
    expect(exits).toEqual([]);
    writePending({ ...p, result: "reverted", at: Date.now() - BIND_COOLDOWN_MS - 1000 });
    expect((await rebind(module, req("/api/dashboard/rebind", {}))).status).toBe(202);
  });

  test("an agent is refused", async () => {
    const { module, exits } = fake();
    const r = req("/api/dashboard/rebind", {});
    markActor(r, "manager:abc");
    expect((await rebind(module, r)).status).toBe(403);
    expect(readPending()).toBeNull();
    expect(exits).toEqual([]);
  });

  test("a page that is neither this computer nor its tunnel is refused (local-only)", async () => {
    const { module } = fake();
    const lan = allowlists({ allowedHosts: [], allowedOrigins: [] }, "192.168.1.5", PORT);
    const r = req("/api/dashboard/rebind", {}, `192.168.1.5:${PORT}`);
    const res = await module.write(r, db, "/api/dashboard/rebind", { ...session, access: lan }, PORT);
    expect(res.status).toBe(403);
    expect(readPending()).toBeNull();
  });

  test("a write without the token is refused before anything happens", async () => {
    const { module } = fake();
    const r = new Request(`http://127.0.0.1:${PORT}/api/dashboard/rebind`, { method: "POST", headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json" }, body: "{}" });
    expect((await rebind(module, r)).status).toBe(403);
    expect(readPending()).toBeNull();
  });
});

describe("POST /api/dashboard/rebind/confirm", () => {
  test("accepts the pending change's nonce once, and only that", async () => {
    const { module } = fake();
    const p = armPending({ host: "127.0.0.1", port: PORT }, NEXT);
    const wrong = await rebind(module, req("/api/dashboard/rebind/confirm", { nonce: "nope" }));
    expect(wrong.status).toBe(409);
    expect(readPending()).not.toBeNull();
    const ok = await rebind(module, req("/api/dashboard/rebind/confirm", { nonce: p.nonce }));
    expect(ok.status).toBe(200);
    expect(readPending()).toBeNull();
    expect((await rebind(module, req("/api/dashboard/rebind/confirm", { nonce: p.nonce }))).status).toBe(409);
  });

  test("needs only the page's write check: a page on the new LAN address confirms", async () => {
    const { module } = fake();
    const lan = allowlists({ allowedHosts: [], allowedOrigins: [] }, "192.168.1.5", PORT);
    const p = armPending({ host: "127.0.0.1", port: PORT }, { host: "192.168.1.5", port: PORT });
    const r = req("/api/dashboard/rebind/confirm", { nonce: p.nonce }, `192.168.1.5:${PORT}`);
    const res = await module.write(r, db, "/api/dashboard/rebind/confirm", { ...session, access: lan }, PORT);
    expect(res.status).toBe(200);
  });

  test("without a token it is refused and the change stays pending", async () => {
    const { module } = fake();
    const p = armPending({ host: "127.0.0.1", port: PORT }, NEXT);
    const r = new Request(`http://127.0.0.1:${PORT}/api/dashboard/rebind/confirm`, { method: "POST", headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json" }, body: JSON.stringify({ nonce: p.nonce }) });
    expect((await rebind(module, r)).status).toBe(403);
    expect(readPending()).not.toBeNull();
  });
});
