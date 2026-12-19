import { afterEach, beforeEach, expect, test } from "bun:test";
import { acquireProfile, listProfiles, noteProfile } from "../src/browser/browser.profiles.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// /api/browser/*: the lists hold no pids, ports or caller ids; login, close and profile delete are the owner's (403 for agents).

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4567;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const BASE = `http://127.0.0.1:${PORT}`;

let rig: Rig;
let site: PageServer;
const savedDeps = browserApiDeps.deps;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
  browserApiDeps.deps = () => rig.deps;
});
afterEach(async () => {
  browserApiDeps.deps = savedDeps;
  await site.stop();
  rig.stop();
});

const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "read the bill" }, caller(), rig.deps);
const get = async (path: string) => {
  const res = await browserModule.read(undefined as never, new URL(`${BASE}${path}`));
  return { status: res!.status, body: (await res!.json()) as Record<string, any> };
};
function req(method: string, path: string, body?: unknown, agent = false): Request {
  const r = new Request(`${BASE}${path}`, {
    method,
    headers: { origin: BASE, "x-cm-token": TOKEN, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (agent) markActor(r, "manager:abcdef123456");
  return r;
}
const write = async (r: Request) => {
  const res = await browserModule.write(r, undefined as never, new URL(r.url).pathname, SESSION, PORT);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

test("the write routes are registered as writes; the GETs are not", () => {
  expect(isWriteRoute("POST", "/api/browser/sessions")).toBe(true);
  expect(isWriteRoute("DELETE", "/api/browser/sessions/b-abcdef12-1")).toBe(true);
  expect(isWriteRoute("DELETE", "/api/browser/profiles/admin")).toBe(true);
  expect(isWriteRoute("GET", "/api/browser/sessions")).toBe(false);
  expect(isWriteRoute("POST", "/api/browser/profiles/admin/login")).toBe(false); // removed in v2: Log in is POST sessions {login: true}
});

test("GET sessions lists each one without its daemon pid, stream port or caller id", async () => {
  const s = await open();
  const { status, body } = await get("/api/browser/sessions");
  expect(status).toBe(200);
  expect(body.sessions).toHaveLength(1);
  expect(body.cap).toBeGreaterThanOrEqual(2); // sessionCap: 2 to 8, by the machine's memory
  expect(body.cap).toBeLessThanOrEqual(8);
  expect(body.sessions[0]).toMatchObject({ id: s.id, profile: "admin", control: "agent", daemonPid: null, streamPort: null, handBackAt: null });
  expect(body.sessions[0].owner).toEqual({ callerId: null, agent: "agent", task: "read the bill" });
  expect(JSON.stringify(body)).not.toContain(String(readSession(s.id)!.daemonPid));
  expect((await get("/api/browser/nope")).status).toBe(404);
});

test("GET profiles lists the saved profiles", async () => {
  await noteProfile("admin", { note: "the shop's admin login" });
  const { status, body } = await get("/api/browser/profiles");
  expect(status).toBe(200);
  expect(body.profiles).toEqual([expect.objectContaining({ name: "admin", note: "the shop's admin login", heldBy: null })]);
});

test("DELETE a session closes that exact one; agents get 403 and the session stays", async () => {
  const [a, b] = [await open(), await open()];
  expect(await write(req("DELETE", `/api/browser/sessions/${a.id}`, undefined, true))).toMatchObject({ status: 403 });
  expect(readSession(a.id)).not.toBeNull();
  expect(await write(req("DELETE", `/api/browser/sessions/${a.id}`))).toEqual({ status: 200, body: { closed: a.id } });
  expect(readSession(a.id)).toBeNull();
  expect(rig.fake.session(a.id)).toBeNull();
  expect(readSession(b.id)).not.toBeNull();
  expect((await write(req("DELETE", `/api/browser/sessions/${a.id}`))).status).toBe(404);
  expect((await write(req("DELETE", "/api/browser/sessions/not-an-id"))).status).toBe(400);
});

test("a write without the page's token is refused before anything runs", async () => {
  const s = await open();
  const r = new Request(`${BASE}/api/browser/sessions/${s.id}`, { method: "DELETE", headers: { origin: BASE } });
  expect((await write(r)).status).toBe(403);
  expect(readSession(s.id)).not.toBeNull();
});

test("POST sessions opens a headless browser the owner holds from the start; agents get 403", async () => {
  expect((await write(req("POST", "/api/browser/sessions", { profile: "admin", url: `${site.url}/login` }, true))).status).toBe(403);
  expect(rig.fake.calls()).toEqual([]);
  const { status, body } = await write(req("POST", "/api/browser/sessions", { profile: "admin", url: `${site.url}/login` }));
  expect(status).toBe(200);
  expect(body.session).toMatchObject({
    profile: "admin", headed: false, control: "owner", startedBy: "owner", attached: null, login: false,
    owner: { callerId: null, agent: "owner", task: "" }, daemonPid: null, streamPort: null,
  });
  const id = body.session.id as string;
  expect(id).toMatch(/^b-owner-\d+$/);
  expect(rig.fake.session(id)!.headed).toBe(false);
  expect(rig.fake.session(id)!.url).toContain("/login");
  expect(readSession(id)!.controlBy).toMatch(/^dashboard/);
  // GET lists it with the same v2 fields; a v1 file without them reads as agent-started.
  const listed = (await get("/api/browser/sessions")).body.sessions.find((s: { id: string }) => s.id === id);
  expect(listed).toMatchObject({ startedBy: "owner", attached: null, login: false });
  const old = await open();
  expect((await get("/api/browser/sessions")).body.sessions.find((s: { id: string }) => s.id === old.id)).toMatchObject({ startedBy: "agent", attached: null, login: false });
});

test("POST sessions refuses a bad body with 400 before anything runs", async () => {
  for (const body of [{}, { profile: "Bad Name" }, { profile: "a", url: 5 }, { profile: "a", login: "yes" }, { profile: "a", url: "file:///etc/passwd" }]) {
    expect((await write(req("POST", "/api/browser/sessions", body))).status).toBe(400);
  }
  expect(rig.fake.calls().filter((c) => c.argv.includes("open"))).toEqual([]);
});

test("Log in: a busy profile is refused with 409 before any window opens; Done records lastLoginAt", async () => {
  const held = await acquireProfile("busy", "b-abcdef12-9");
  const r = await write(req("POST", "/api/browser/sessions", { profile: "busy", login: true, url: `${site.url}/login` }));
  expect(r.status).toBe(409);
  expect(r.body.error).toMatch(/in use/);
  expect(rig.fake.calls()).toEqual([]);
  await held.release();
  const { body } = await write(req("POST", "/api/browser/sessions", { profile: "admin", login: true, url: `${site.url}/login` }));
  expect(body.session).toMatchObject({ login: true, control: "owner", owner: { task: "log in by hand" } });
  expect(listProfiles().find((p) => p.name === "admin")?.lastLoginAt ?? null).toBeNull();
  expect(await write(req("DELETE", `/api/browser/sessions/${body.session.id}`))).toEqual({ status: 200, body: { closed: body.session.id } });
  expect(listProfiles().find((p) => p.name === "admin")?.lastLoginAt).toEqual(expect.any(String));
});

test("closing a plain owner session records no login", async () => {
  const { body } = await write(req("POST", "/api/browser/sessions", { profile: "admin", url: `${site.url}/login` }));
  expect((await write(req("DELETE", `/api/browser/sessions/${body.session.id}`))).status).toBe(200);
  expect(listProfiles().find((p) => p.name === "admin")?.lastLoginAt ?? null).toBeNull();
});

test("DELETE a profile removes it; 409 while a session holds it; agents get 403", async () => {
  await noteProfile("old", { note: "" });
  expect((await write(req("DELETE", "/api/browser/profiles/old", undefined, true))).status).toBe(403);
  expect(await write(req("DELETE", "/api/browser/profiles/old"))).toEqual({ status: 200, body: { removed: "old" } });
  expect(listProfiles().map((p) => p.name)).not.toContain("old");
  const held = await acquireProfile("busy", "b-abcdef12-9");
  const r = await write(req("DELETE", "/api/browser/profiles/busy"));
  expect(r.status).toBe(409);
  expect(r.body.error).toMatch(/in use/);
  await held.release();
  expect((await write(req("DELETE", "/api/browser/profiles/busy"))).status).toBe(200);
});
