import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { remotesApiDeps } from "../src/server/remotes.api.ts";
import { call, h, HANDLERS, LOOP, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const realSsh = nodesApiDeps.runSsh;
const realBind = remotesApiDeps.bindable;
let sshCalls: string[][];
let kicks: number;
let hostStop: (() => void) | null;
let status: string;
const STATUS = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, dashboard: { port: 5757, running: true } });
const T = { "x-cm-token": TOKEN };
const tunnels = () => { const d = openNodesDb(); try { return d.query("SELECT node, localPort, remotePort, tunnelOn FROM remotes ORDER BY node").all() as { node: string; localPort: number; remotePort: number; tunnelOn: number }[]; } finally { d.close(); } };
const seedNode = (name: string) => { const d = openNodesDb(); d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES (?,?,1,'streaming')", [name, `${name}-ssh`]); d.close(); };
const startHost = () => {
  const host = serveHost({ handlers: { ...HANDLERS, "remotes.kick": () => { kicks++; return { kicked: true as const }; } }, log: () => {} });
  hostStop = () => host.stop();
};
const agent = (method: string, path: string, body?: unknown) => { const r = req(method, path, body); markActor(r, "manager:abc"); return r; };

beforeEach(() => {
  h.db = openDb();
  sshCalls = []; kicks = 0; hostStop = null; status = STATUS;
  nodesApiDeps.runSsh = async (_a, remote) => { sshCalls.push(remote); return { code: 0, stdout: remote[1] === "status" ? status : "", stderr: "", timedOut: false, authFailed: false } satisfies SshResult; };
  remotesApiDeps.bindable = () => true; // test-only: no real port binding
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; remotesApiDeps.bindable = realBind; hostStop?.(); h.db.close(); });

describe("POST /api/remotes", () => {
  test("adds a node and its tunnel, answers 201, and kicks a running host", async () => {
    startHost();
    const r = await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ remote: { name: "noc", remotePort: 5757, tunnelOn: true }, warning: null, hostRunning: true });
    expect(tunnels()).toHaveLength(1);
    expect(sshCalls.filter((c) => c[1] === "status")).toHaveLength(1);
    expect(kicks).toBe(1);
  });

  test("with the host stopped the remote is still saved and hostRunning is false", async () => {
    const r = await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
    expect(r.status).toBe(201);
    expect(r.body.hostRunning).toBe(false);
    expect(tunnels()).toHaveLength(1);
  });

  test("a node whose claude-manager is too old is added without a tunnel and says why", async () => {
    status = JSON.stringify({ protocol: 1, nodeVersion: "3.0.0", claudeSignedIn: true });
    const r = await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
    expect(r.status).toBe(201);
    expect(r.body.remote).toBeNull();
    expect(String(r.body.warning)).toContain("upgrade claude-manager");
    expect(tunnels()).toEqual([]);
  });

  test("validates the body and the names", async () => {
    expect((await call(req("POST", "/api/remotes", {}))).status).toBe(400);
    expect((await call(req("POST", "/api/remotes", { name: "x", alias: 5 }))).status).toBe(400);
    expect((await call(req("POST", "/api/remotes", { name: "-bad", alias: "x" }))).status).toBe(400);
    expect((await call(req("POST", "/api/remotes", { name: "new" }))).status).toBe(400); // a new node needs an alias
    expect(sshCalls).toEqual([]);
  });
});

describe("POST /api/remotes/:name/tunnel", () => {
  test("down keeps the row with tunnelOn false; up turns it on again", async () => {
    await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
    const port = tunnels()[0]!.localPort;
    const down = await call(req("POST", "/api/remotes/noc/tunnel", { on: false }));
    expect(down.body.remote).toMatchObject({ tunnelOn: false, localPort: port });
    const up = await call(req("POST", "/api/remotes/noc/tunnel", { on: true }));
    expect(up.body.remote).toMatchObject({ tunnelOn: true, localPort: port });
  });

  test("a plain node gets a tunnel on up; unknown node 404; bad on 400", async () => {
    seedNode("plain");
    expect((await call(req("POST", "/api/remotes/plain/tunnel", { on: true }))).body.remote).toMatchObject({ name: "plain", tunnelOn: true });
    expect((await call(req("POST", "/api/remotes/ghost/tunnel", { on: true }))).status).toBe(404);
    expect((await call(req("POST", "/api/remotes/plain/tunnel", { on: "yes" }))).status).toBe(400);
    expect((await call(req("POST", "/api/remotes/%zz/tunnel", { on: true }))).status).toBe(400);
  });
});

describe("DELETE /api/nodes/:name", () => {
  test("removes the node with its tunnel and kicks a running host; a stopped host is fine", async () => {
    startHost();
    await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
    kicks = 0;
    expect((await call(req("DELETE", "/api/nodes/noc"))).body).toMatchObject({ removed: "noc" });
    expect(tunnels()).toEqual([]);
    expect(kicks).toBe(1);
    hostStop?.(); hostStop = null;
    seedNode("n2");
    expect((await call(req("DELETE", "/api/nodes/n2"))).status).toBe(200);
  });
});

describe("kick is best effort", () => {
  test("a host that fails the kick still gets the change reported as done, with a warning", async () => {
    const host = serveHost({ handlers: { ...HANDLERS, "remotes.kick": () => { throw new Error("boom"); } }, log: () => {} });
    hostStop = () => host.stop();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await call(req("POST", "/api/remotes", { name: "noc", alias: "noc-1" }));
      const r = await call(req("DELETE", "/api/nodes/noc"));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ removed: "noc" });
      expect(tunnels()).toEqual([]);
      expect(warn.mock.calls.some((c) => String(c[0]).includes("remotes.kick failed"))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("who may write", () => {
  test("an agent caller is refused: 403, no ssh, no row change, no kick", async () => {
    startHost();
    seedNode("n1");
    for (const r of [agent("POST", "/api/remotes", { name: "new", alias: "new-1" }), agent("POST", "/api/remotes/n1/tunnel", { on: true })]) expect((await call(r)).status).toBe(403);
    expect(sshCalls).toEqual([]);
    expect(tunnels()).toEqual([]);
    expect(kicks).toBe(0);
  });

  test("no token, a proxy header or a tunnelled browser is 403 and changes nothing", async () => {
    const body = { name: "noc", alias: "noc-1" };
    expect((await call(req("POST", "/api/remotes", body, { "x-cm-token": "" }))).status).toBe(403);
    expect((await call(req("POST", "/api/remotes", body, { "x-forwarded-for": "10.0.0.2" }))).status).toBe(403);
    const tunnelled = new Request("http://localhost:5858/api/remotes", {
      method: "POST", body: JSON.stringify(body),
      headers: { host: "localhost:5858", origin: "http://localhost:5858", "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" },
    });
    expect((await call(tunnelled)).status).toBe(403);
    expect(sshCalls).toEqual([]);
    expect(tunnels()).toEqual([]);
  });
});

describe("GET /api/remotes/events", () => {
  test("needs the token and the owner's own page", async () => {
    expect((await call(req("GET", "/api/remotes/events"))).status).toBe(403);
    expect((await call(req("GET", "/api/remotes/events", undefined, { ...T, "x-forwarded-for": "10.0.0.2" }))).status).toBe(403);
  });

  test("with the host stopped it is one NDJSON line with hostRunning false, then the end", async () => {
    const res = handleRequest(req("GET", "/api/remotes/events", undefined, T), h.db, 5757, undefined, LOOP) as Response | Promise<Response>;
    const r = await res;
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("ndjson");
    expect(JSON.parse((await r.text()).trim())).toEqual({ type: "remotes", remotes: [], hostRunning: false });
  });
});

