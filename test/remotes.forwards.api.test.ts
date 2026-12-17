import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { ForwardView } from "../src/nodes/nodes.view.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { remotesForwardsDeps } from "../src/server/remotes.forwards.api.ts";
import { portFree } from "../src/nodes/remotes.forwards.ts";
import { call, h, HANDLERS, LOOP, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const realFree = remotesForwardsDeps.portFree;
const T = { "x-cm-token": TOKEN };
let kicks: number, hostStop: (() => void) | null, liveForwards: ForwardView[] | undefined, blocker: Server | null;
const seedNode = (name: string) => { const d = openNodesDb(); d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'streaming')", [name, `${name}-ssh`]); d.close(); };
const rows = () => { const d = openNodesDb(); try { return d.query("SELECT node, localPort, remoteHost, remotePort, label FROM forwards ORDER BY localPort").all(); } finally { d.close(); } };
const startHost = () => {
  const host = serveHost({
    handlers: { ...HANDLERS, "remotes.kick": () => { kicks++; return { kicked: true as const }; }, "remotes.state": () => ({ remotes: [], forwards: liveForwards }) as never,
      "remotes.subscribe": (_a, ctx) => { ctx.push({ type: "remotes", remotes: [], forwards: liveForwards }); return { subscribed: true as const }; } },
    log: () => {},
  });
  hostStop = () => host.stop();
};
const live = (over: Partial<ForwardView> = {}): ForwardView => ({ node: "r1", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 80, label: null, state: "connected", reason: null, nextRetryAt: null, listening: false, blocked: null, suggested: null, ...over });

beforeEach(() => {
  h.db = openDb();
  kicks = 0; hostStop = null; liveForwards = undefined; blocker = null;
  remotesForwardsDeps.portFree = async () => true; // test-only: no real port binding unless a test sets it
  seedNode("r1");
});
afterEach(() => { remotesForwardsDeps.portFree = realFree; hostStop?.(); blocker?.close(); h.db.close(); });

describe("POST /api/remotes/:name/forwards", () => {
  test("adds a forward, answers 201 and kicks a running host", async () => {
    startHost();
    const r = await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80, label: "web" }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ forward: { node: "r1", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 80, label: "web", state: "stopped" }, hostRunning: true });
    expect(rows()).toEqual([{ node: "r1", localPort: 3000, remoteHost: "127.0.0.1", remotePort: 80, label: "web" }]);
    expect(kicks).toBe(1);
  });

  test("validates the body: 400 and nothing stored", async () => {
    for (const body of [{}, { localPort: "3000", remotePort: 80 }, { localPort: 0, remotePort: 80 }, { localPort: 80, remotePort: 80, remoteHost: "-oX" }, { localPort: 80, remotePort: 80, remoteHost: 5 }, { localPort: 80, remotePort: 80, label: 5 }]) {
      expect((await call(req("POST", "/api/remotes/r1/forwards", body))).status).toBe(400);
    }
    expect(rows()).toEqual([]);
  });

  test("unknown node 404; a taken port 409 with a hint; a busy laptop port 409", async () => {
    expect((await call(req("POST", "/api/remotes/ghost/forwards", { localPort: 3000, remotePort: 80 }))).status).toBe(404);
    expect((await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80 }))).status).toBe(201);
    expect((await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 81 }))).status).toBe(409);
    remotesForwardsDeps.portFree = async (p) => p !== 3500;
    const busy = await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3500, remotePort: 81 }));
    expect(busy.status).toBe(409);
    expect(String(busy.body.error)).toContain("3501 is free");
    expect(rows()).toHaveLength(1);
  });
});

describe("DELETE /api/remotes/:name/forwards/:local", () => {
  test("removes the forward and kicks; unknown port 404", async () => {
    startHost();
    await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80 }));
    kicks = 0;
    const r = await call(req("DELETE", "/api/remotes/r1/forwards/3000"));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ removed: 3000, hostRunning: true });
    expect(rows()).toEqual([]);
    expect(kicks).toBe(1);
    expect((await call(req("DELETE", "/api/remotes/r1/forwards/3000"))).status).toBe(404);
    expect((await call(req("DELETE", "/api/remotes/r1/forwards/abc"))).status).toBe(400);
  });
});

describe("PATCH /api/remotes/:name/forwards/:local", () => {
  const seed = () => call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80, label: "web" }));

  test("edits the given fields, answers the stored forward and kicks", async () => {
    startHost();
    await seed();
    kicks = 0;
    const r = await call(req("PATCH", "/api/remotes/r1/forwards/3000", { remotePort: 81, label: null, localPort: 3100 }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ forward: { node: "r1", localPort: 3100, remotePort: 81, label: null, paused: false }, hostRunning: true });
    expect(rows()).toEqual([{ node: "r1", localPort: 3100, remoteHost: "127.0.0.1", remotePort: 81, label: null }]);
    expect(kicks).toBe(1);
  });

  test("pauses and resumes; the list keeps the row with its paused flag", async () => {
    await seed();
    expect((await call(req("PATCH", "/api/remotes/r1/forwards/3000", { paused: true }))).body).toMatchObject({ forward: { paused: true } });
    expect((await call(req("GET", "/api/remotes/r1/forwards", undefined, T))).body).toMatchObject({ forwards: [{ localPort: 3000, paused: true }] });
    expect((await call(req("PATCH", "/api/remotes/r1/forwards/3000", { paused: false }))).body).toMatchObject({ forward: { paused: false } });
  });

  test("400 for an empty or wrongly typed body, 404 for an unknown forward or node, 409 for a taken port", async () => {
    await seed();
    await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3001, remotePort: 81 }));
    for (const body of [{}, { paused: "yes" }, { remotePort: "80" }, { remoteHost: "-oX" }, { label: 5 }, { unknown: 1 }]) {
      expect((await call(req("PATCH", "/api/remotes/r1/forwards/3000", body))).status).toBe(400);
    }
    expect((await call(req("PATCH", "/api/remotes/r1/forwards/abc", { paused: true }))).status).toBe(400);
    expect((await call(req("PATCH", "/api/remotes/r1/forwards/3999", { paused: true }))).status).toBe(404);
    expect((await call(req("PATCH", "/api/remotes/ghost/forwards/3000", { paused: true }))).status).toBe(404);
    expect((await call(req("PATCH", "/api/remotes/r1/forwards/3000", { localPort: 3001 }))).status).toBe(409);
    expect(rows()).toHaveLength(2);
  });

  test("is an owner-only write: an agent is 403 and nothing changes; PATCH on the collection is 405", async () => {
    startHost();
    await seed();
    const agent = req("PATCH", "/api/remotes/r1/forwards/3000", { paused: true }); markActor(agent, "manager:abc");
    expect((await call(agent)).status).toBe(403);
    expect((await call(req("PATCH", "/api/remotes/r1/forwards", { paused: true }))).status).toBe(405);
    expect((await call(req("GET", "/api/remotes/r1/forwards", undefined, T))).body).toMatchObject({ forwards: [{ paused: false }] });
  });
});

describe("GET /api/remotes/:name/forwards", () => {
  test("with the host stopped it lists the saved rows as stopped", async () => {
    await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80, label: "web" }));
    const r = await call(req("GET", "/api/remotes/r1/forwards", undefined, T));
    expect(r.body).toMatchObject({ hostRunning: false, forwards: [{ localPort: 3000, state: "stopped", label: "web", listening: null }] });
  });

  test("with the host running it merges the live state; a host without forwards counts as not running them", async () => {
    startHost();
    await call(req("POST", "/api/remotes/r1/forwards", { localPort: 3000, remotePort: 80, label: "web" }));
    liveForwards = [live()];
    const r = await call(req("GET", "/api/remotes/r1/forwards", undefined, T));
    expect(r.body).toMatchObject({ hostRunning: true, forwards: [{ localPort: 3000, state: "connected", listening: false, label: "web" }] });
    liveForwards = undefined; // an engine from before forwards leaves the field out
    expect((await call(req("GET", "/api/remotes/r1/forwards", undefined, T))).body).toMatchObject({ hostRunning: false, forwards: [{ state: "stopped" }] });
  });

  test("needs the token and the owner's own page", async () => {
    expect((await call(req("GET", "/api/remotes/r1/forwards"))).status).toBe(403);
    expect((await call(req("GET", "/api/remotes/r1/forwards", undefined, { ...T, "x-forwarded-for": "10.0.0.2" }))).status).toBe(401); // the access gate: a proxied request must pair first
    expect((await call(req("GET", "/api/remotes/_ports/3000"))).status).toBe(403);
  });
});

describe("GET /api/remotes/_ports/:port", () => {
  test("answers whether the port is free, with a suggestion when it is not", async () => {
    expect((await call(req("GET", "/api/remotes/_ports/7000", undefined, T))).body).toEqual({ port: 7000, free: true, suggested: null });
    await call(req("POST", "/api/remotes/r1/forwards", { localPort: 7000, remotePort: 80 }));
    expect((await call(req("GET", "/api/remotes/_ports/7000", undefined, T))).body).toEqual({ port: 7000, free: false, suggested: 7001 });
    expect((await call(req("GET", "/api/remotes/_ports/abc", undefined, T))).status).toBe(400);
    expect((await call(req("GET", "/api/remotes/_ports/99999", undefined, T))).status).toBe(400);
  });

  test("any write on _ports is 405 and stores nothing", async () => {
    for (const method of ["POST", "DELETE", "PUT"]) {
      expect((await call(req(method, "/api/remotes/_ports/3000", { localPort: 3000, remotePort: 80 }))).status).toBe(405);
    }
    expect(rows()).toEqual([]);
  });

  test("sees a real listener on 127.0.0.1 as busy", async () => {
    remotesForwardsDeps.portFree = portFree;
    blocker = createServer().listen(0, "127.0.0.1");
    await new Promise<void>((r) => blocker!.once("listening", r));
    const port = (blocker.address() as { port: number }).port;
    const r = await call(req("GET", `/api/remotes/_ports/${port}`, undefined, T));
    expect(r.body).toMatchObject({ port, free: false });
  });
});

describe("who may write", () => {
  test("an agent, no token, a proxy header or a tunnelled browser is 403 and changes nothing", async () => {
    startHost();
    const body = { localPort: 3000, remotePort: 80 };
    const agent = req("POST", "/api/remotes/r1/forwards", body); markActor(agent, "manager:abc");
    expect((await call(agent)).status).toBe(403);
    expect((await call(req("POST", "/api/remotes/r1/forwards", body, { "x-cm-token": "" }))).status).toBe(403);
    expect((await call(req("POST", "/api/remotes/r1/forwards", body, { "x-forwarded-for": "10.0.0.2" }))).status).toBe(401);
    const tunnelled = new Request("http://localhost:5858/api/remotes/r1/forwards", {
      method: "POST", body: JSON.stringify(body),
      headers: { host: "localhost:5858", origin: "http://localhost:5858", "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" },
    });
    expect((await call(tunnelled)).status).toBe(403);
    const delAgent = req("DELETE", "/api/remotes/r1/forwards/3000"); markActor(delAgent, "manager:abc");
    expect((await call(delAgent)).status).toBe(403);
    expect(rows()).toEqual([]);
    expect(kicks).toBe(0);
  });
});

describe("GET /api/remotes/events", () => {
  test("carries the host's forwards, and leaves the field out when the host sent none", async () => {
    startHost();
    liveForwards = [live()];
    const read = async () => {
      const res = (await handleRequest(req("GET", "/api/remotes/events", undefined, T), h.db, 5757, undefined, LOOP)) as Response;
      const reader = res.body!.getReader();
      const first = JSON.parse(new TextDecoder().decode((await reader.read()).value));
      await reader.cancel();
      return first as Record<string, unknown>;
    };
    expect(await read()).toMatchObject({ type: "remotes", hostRunning: true, forwards: [{ node: "r1", localPort: 3000, listening: false }] });
    liveForwards = undefined;
    expect("forwards" in (await read())).toBe(false);
  });
});
