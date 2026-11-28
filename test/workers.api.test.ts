import { describe, expect, test } from "bun:test";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { hostDownOk } from "../src/server/api.routes.ts";
import { makeWorkersModule, type WorkersHostCaller } from "../src/server/workers.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const db = undefined as never; // the module never touches the database

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(reply: (req: Sent) => unknown = () => ({ results: [{ taskId: "t1", outcome: "stopped" }] })) {
  const sent: Sent[] = [];
  const call: WorkersHostCaller = async (req) => {
    sent.push(req as Sent);
    const out = reply(req as Sent);
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, mod: makeWorkersModule(call) };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const post = (mod: Mod, path: string, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}${path}`, {
      method: "POST",
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers },
      body: JSON.stringify(body),
    }),
    db, path, over.session ?? RW, PORT,
  );
const get = (mod: Mod, path: string) => mod.read(db, new URL(`${BASE}${path}`))!;
const W = `/api/managers/${MID}/workers`;

describe("GET /api/managers/:id/workers", () => {
  test("proxies workers.list", async () => {
    const { sent, mod } = fakeHost(() => ({ workers: [{ taskId: "t1" }] }));
    const res = await get(mod, W);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ workers: [{ taskId: "t1" }] });
    expect(sent).toEqual([{ verb: "workers.list", args: { managerId: MID } }]);
  });
  test("a bad manager id is 400 and never reaches the host", async () => {
    const { sent, mod } = fakeHost();
    expect((await get(mod, "/api/managers/..%2Fx/workers")).status).toBe(400);
    expect(sent).toEqual([]);
  });
  test("host 404 passes through; host down is 200 + hostDown through the API wrapper, and a bare 503 without it", async () => {
    expect((await get(fakeHost(() => new HostCallError("no such manager", 404)).mod, W)).status).toBe(404);
    const { mod } = fakeHost(() => new HostDownError("claude-manager host is not running"));
    expect((await get(mod, W)).status).toBe(503);
    const down = await get(hostDownOk(mod), W);
    expect(down.status).toBe(200);
    expect(await down.json()).toMatchObject({ hostDown: true, action: "start-host", error: "claude-manager host is not running" });
  });
});

describe("POST worker actions", () => {
  test.each(["stop", "pause", "resume"])("%s one worker with by = loopback", async (action) => {
    const { sent, mod } = fakeHost();
    const res = await post(mod, `${W}/t1/${action}`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [{ taskId: "t1", outcome: "stopped" }] });
    expect(sent).toEqual([{ verb: "workers.control", args: { managerId: MID, taskId: "t1", action, by: "loopback" } }]);
  });
  test("force is forwarded", async () => {
    const { sent, mod } = fakeHost();
    await post(mod, `${W}/t1/stop`, { force: true });
    expect(sent[0]!.args.force).toBe(true);
  });
  test("stop-all needs confirm: true", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, `${W}/stop-all`, {})).status).toBe(400);
    expect((await post(mod, `${W}/stop-all`, { confirm: "yes" })).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await post(mod, `${W}/stop-all`, { confirm: true, force: true })).status).toBe(200);
    expect(sent).toEqual([{ verb: "workers.control", args: { managerId: MID, all: true, action: "stop", force: true, by: "loopback" } }]);
  });
  test("bad ids and bad force are 400 and never reach the host", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, `${W}/${"x".repeat(65)}/stop`, {})).status).toBe(400);
    expect((await post(mod, `${W}/a.b/stop`, {})).status).toBe(400);
    expect((await post(mod, "/api/managers/a%2Fb/workers/t1/stop", {})).status).toBe(400);
    expect((await post(mod, `${W}/t1/stop`, { force: "yes" })).status).toBe(400);
    expect(sent).toEqual([]);
  });
  test("host 404, 409 and 503 pass through", async () => {
    expect((await post(fakeHost(() => new HostCallError("no such worker", 404)).mod, `${W}/t1/stop`, {})).status).toBe(404);
    const unsafe = await post(fakeHost(() => new HostCallError("worker is mid-write; use force", 409)).mod, `${W}/t1/stop`, {});
    expect(unsafe.status).toBe(409);
    expect(await unsafe.json()).toEqual({ error: "worker is mid-write; use force" });
    const down = await post(fakeHost(() => new HostDownError("claude-manager host is not running")).mod, `${W}/stop-all`, { confirm: true });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ action: "start-host" });
  });
  test("write guards: read-only, missing token and foreign origin are 403", async () => {
    const { sent, mod } = fakeHost();
    expect((await post(mod, `${W}/t1/stop`, {}, { session: RO })).status).toBe(403);
    expect((await post(mod, `${W}/t1/stop`, {}, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await post(mod, `${W}/t1/stop`, {}, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect(sent).toEqual([]);
  });
  test("routing: only POST action and stop-all are write routes", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("POST", `${W}/t1/stop`)).toBe(true);
    expect(mod.isWrite("POST", `${W}/stop-all`)).toBe(true);
    expect(mod.isWrite("GET", `${W}/t1/stop`)).toBe(false);
    expect(mod.isWrite("POST", W)).toBe(false);
    expect(mod.matches(W)).toBe(true);
    expect(mod.matches(`/api/managers/${MID}`)).toBe(false);
  });
});
