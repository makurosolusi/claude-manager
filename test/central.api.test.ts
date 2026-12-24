import { describe, expect, test } from "bun:test";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { markActor } from "../src/server/access.guard.ts";
import { API_MODULES, hostDownOk, isWriteRoute } from "../src/server/api.routes.ts";
import { AGENT_REFUSED, CENTRAL_PATH, makeCentralModule, type CentralRequest } from "../src/server/central.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5758;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const db = undefined as never; // the module never touches the database
const RECORD = { id: "aaaaaaaa-0000-4000-8000-0000000000c1", agent: "central", central: true }; // test-only partial record

function fakeHost(reply: () => unknown = () => RECORD) {
  const sent: CentralRequest[] = [];
  const mod = makeCentralModule(async (req) => {
    sent.push(req);
    const out = reply();
    if (out instanceof Error) throw out;
    return out;
  });
  return { sent, mod };
}

const request = (over: { headers?: Record<string, string> } = {}) =>
  new Request(`${BASE}${CENTRAL_PATH}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: "{}" });

describe("POST /api/central", () => {
  test("the owner gets the Central record; the host is asked central.ensure as loopback", async () => {
    const { sent, mod } = fakeHost();
    const res = await mod.write(request(), db, CENTRAL_PATH, RW, PORT);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(RECORD);
    expect(sent).toEqual([{ verb: "central.ensure", args: { by: "loopback" } }]);
  });

  test("an agent caller gets 403 and the host is never asked", async () => {
    const { sent, mod } = fakeHost();
    const req = request();
    markActor(req, "manager:m1");
    const res = await mod.write(req, db, CENTRAL_PATH, RW, PORT);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe(AGENT_REFUSED);
    expect(sent).toEqual([]);
  });

  test("the write guard runs first: no token is 403, read-only mode refuses", async () => {
    const { sent, mod } = fakeHost();
    expect((await mod.write(request({ headers: { "x-cm-token": "" } }), db, CENTRAL_PATH, RW, PORT)).status).toBe(403);
    expect((await mod.write(request(), db, CENTRAL_PATH, RO, PORT)).status).toBeGreaterThanOrEqual(400);
    expect(sent).toEqual([]);
  });

  test("host errors pass through: down is 503, a refusal keeps its status", async () => {
    expect((await fakeHost(() => new HostDownError("down")).mod.write(request(), db, CENTRAL_PATH, RW, PORT)).status).toBe(503);
    const refused = await fakeHost(() => new HostCallError("no", 409)).mod.write(request(), db, CENTRAL_PATH, RW, PORT);
    expect(refused.status).toBe(409);
  });

  const get = () => new Request(`${BASE}${CENTRAL_PATH}`);
  const read = async (mod: ReturnType<typeof fakeHost>["mod"], req = get()) => (await mod.read(db, new URL(req.url), req))!;

  test("GET: the owner gets the overview; the host is asked central.overview with no caller", async () => {
    const overview = { projects: [], more: 0, handoffs: [] };
    const { sent, mod } = fakeHost(() => overview);
    const res = await read(mod);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(overview);
    expect(sent).toEqual([{ verb: "central.overview", args: {} }]);
  });

  test("GET: an agent caller gets 403 and the host is never asked", async () => {
    const { sent, mod } = fakeHost();
    const req = get();
    markActor(req, "manager:m1");
    const res = await read(mod, req);
    expect(res.status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("GET: a stopped host is 503 here, and an ordinary answer through the registered module", async () => {
    expect((await read(fakeHost(() => new HostDownError("down")).mod)).status).toBe(503);
    const wrapped = hostDownOk(fakeHost(() => new HostDownError("down")).mod);
    const res = await read(wrapped);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hostDown: true });
  });

  test("registered: POST is a write route, GET is not", () => {
    expect(API_MODULES.some((m) => m.matches(CENTRAL_PATH))).toBe(true);
    expect(isWriteRoute("POST", CENTRAL_PATH)).toBe(true);
    expect(isWriteRoute("GET", CENTRAL_PATH)).toBe(false);
  });
});
