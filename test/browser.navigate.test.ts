import { afterEach, beforeEach, expect, test } from "bun:test";
import { readSessionRows } from "../src/browser/browser.ledger.ts";
import { readSession, updateSession } from "../src/browser/browser.registry.ts";
import { openAsOwner } from "../src/browser/browser.owner.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// POST /api/browser/sessions/:id/navigate: a chat link goes to the session the owner already holds (B1 got a 409 instead).

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4568;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const BASE = `http://127.0.0.1:${PORT}`;
const OWNER = { by: "dashboard", agent: false, id: null } as const;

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

const heldByOwner = (login = false) => openAsOwner({ profile: "chat-links", url: `${site.url}/account`, login }, OWNER, rig.deps);
async function navigate(id: string, body: unknown, over: { agent?: boolean; headers?: Record<string, string> } = {}) {
  const path = `/api/browser/sessions/${id}/navigate`;
  const r = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(body) });
  if (over.agent) markActor(r, "manager:abcdef123456");
  const res = await browserModule.write(r, undefined as never, path, SESSION, PORT);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test("the route is a write route", () => {
  expect(isWriteRoute("POST", "/api/browser/sessions/b-owner-1/navigate")).toBe(true);
  expect(isWriteRoute("GET", "/api/browser/sessions/b-owner-1/navigate")).toBe(false);
});

test("goes to the page in the open session, updates it and leaves an open row in the ledger", async () => {
  const s = await heldByOwner();
  const { status, body } = await navigate(s.id, { url: `${site.url}/login` });
  expect(status).toBe(200);
  expect(body.session).toMatchObject({ id: s.id, lastAction: "open", daemonPid: null, streamPort: null });
  expect(body.session.url).toContain("/login");
  expect(rig.fake.session(s.id)!.url).toContain("/login");
  expect(readSession(s.id)!.url).toContain("/login");
  const rows = await readSessionRows(s.id);
  const opens = rows.filter((r) => r.verb === "open"); // the first is the session's own opening
  expect(opens).toHaveLength(2);
  expect(opens[1]).toMatchObject({ session: s.id, decision: "allow", result: "ok", agent: "owner" });
  expect(opens[1]!.target).toContain("/login");
});

test("an agent, a missing token and a wrong origin are refused before anything runs", async () => {
  const s = await heldByOwner();
  const before = rig.fake.calls().length;
  expect((await navigate(s.id, { url: `${site.url}/login` }, { agent: true })).status).toBe(403);
  expect((await navigate(s.id, { url: `${site.url}/login` }, { headers: { "x-cm-token": "x".repeat(64) } })).status).toBe(403);
  expect((await navigate(s.id, { url: `${site.url}/login` }, { headers: { origin: "http://evil.test" } })).status).toBe(403);
  expect(rig.fake.calls().length).toBe(before);
});

test("only http and https addresses: javascript:, file:, data:, junk and a missing url are 400", async () => {
  const s = await heldByOwner();
  const before = rig.fake.calls().length;
  for (const body of [{}, { url: 5 }, { url: "" }, { url: "javascript:alert(1)" }, { url: "file:///etc/passwd" }, { url: "data:text/html,x" }, { url: "not a url" }, { url: `https://a.test/${"x".repeat(3000)}` }]) {
    expect((await navigate(s.id, body)).status).toBe(400);
  }
  expect((await navigate("nope", { url: `${site.url}/` })).status).toBe(400);
  expect(rig.fake.calls().length).toBe(before);
});

test("no such session is 404; the agent in control and a Log in session are 409", async () => {
  expect((await navigate("b-owner-99", { url: `${site.url}/` })).status).toBe(404);
  const s = await heldByOwner();
  updateSession(s.id, (r) => void (r.control = "agent"));
  expect((await navigate(s.id, { url: `${site.url}/login` })).status).toBe(409);
  rig.stop();
  rig = makeRig();
  browserApiDeps.deps = () => rig.deps;
  const login = await heldByOwner(true);
  expect((await navigate(login.id, { url: `${site.url}/login` })).status).toBe(409);
});

test("a page the browser cannot reach is 502 and the failure is on the ledger", async () => {
  const s = await heldByOwner();
  const failing = { ...rig.deps, run: async (argv: string[]) => (argv.includes("open") ? { code: 1, out: "", err: "net::ERR_CONNECTION_REFUSED at /Users/x/secret" } : rig.deps.run(argv)) };
  browserApiDeps.deps = () => failing;
  const { status, body } = await navigate(s.id, { url: "https://unreachable.test/" });
  expect(status).toBe(502);
  expect(body.error).toContain("ERR_CONNECTION_REFUSED");
  expect(body.error).not.toContain("/Users/x");
  expect((await readSessionRows(s.id)).filter((r) => r.verb === "open" && r.result === "error")).toHaveLength(1);
});

test("a page that is parsed but still loading is a success, not 502", async () => {
  const s = await heldByOwner();
  const run = rig.deps.run;
  rig.deps.run = async (argv, stdin) => {
    const r = await run(argv, stdin);
    return argv.includes("open") ? { code: 1, out: "", err: "✗ Timed out after 5000ms waiting for load state 'load'\n" } : r;
  };
  expect((await navigate(s.id, { url: `${site.url}/login` })).status).toBe(200);
});
