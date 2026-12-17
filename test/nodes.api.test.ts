import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import type { SshResult } from "../src/nodes/nodes.ssh.ts";
import { markActor } from "../src/server/access.guard.ts";
import { nodesApiDeps } from "../src/server/nodes.api.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const realSsh = nodesApiDeps.runSsh;
let sshCalls: string[][];
let answer: (remote: string[]) => Partial<SshResult>;
const STATUS = JSON.stringify({ protocol: 1, nodeVersion: "3.1.0", claudeSignedIn: true, unattended: false, freeDiskBytes: 7 });
const T = { "x-cm-token": TOKEN };
const rows = () => { const d = openNodesDb(); try { return d.query("SELECT name FROM nodes ORDER BY name").all().map((r) => (r as { name: string }).name); } finally { d.close(); } };
const seed = (names: string[]) => {
  const d = openNodesDb();
  for (const n of names) {
    d.run("INSERT INTO nodes (name, alias, addedAt, state, lastSeenAt) VALUES (?,?,1,'streaming',?)", [n, `${n}-ssh`, Date.now()]);
    for (const id of ["a", "b"]) d.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,1,'blocker','T','','[]',1,1)", [id, n]);
  }
  d.close();
};
const unackedOf = (node: string) => { const d = openNodesDb(); try { return (d.query("SELECT COUNT(*) AS n FROM inbox WHERE node=? AND ackedAt IS NULL").get(node) as { n: number }).n; } finally { d.close(); } };

beforeEach(() => {
  h.db = openDb();
  sshCalls = []; answer = (r) => (r[1] === "status" ? { stdout: STATUS } : {});
  nodesApiDeps.runSsh = async (_a, remote) => { sshCalls.push(remote); return { code: 0, stdout: "", stderr: "", timedOut: false, authFailed: false, ...answer(remote) }; };
});
afterEach(() => { nodesApiDeps.runSsh = realSsh; h.db.close(); });

describe("reads", () => {
  test("GET /api/nodes is [] and does not create nodes.db", async () => {
    const r = await call(req("GET", "/api/nodes", undefined, T));
    expect(r).toEqual({ status: 200, body: { nodes: [] } });
    expect(existsSync(join(nodesDir(), "nodes.db"))).toBe(false);
  });
  test("lists nodes, one status call, reports marked untrusted", async () => {
    seed(["noc"]);
    const list = await call(req("GET", "/api/nodes", undefined, T));
    expect((list.body.nodes as { name: string; unacked: number; online: boolean }[])[0]).toMatchObject({ name: "noc", unacked: 2, online: true });
    const st = await call(req("GET", "/api/nodes/noc/status", undefined, T));
    expect(st.body).toMatchObject({ online: true, version: "3.1.0", unattended: false, freeDiskBytes: 7 });
    expect(sshCalls).toHaveLength(1);
    const rep = await call(req("GET", "/api/nodes/noc/reports?limit=1", undefined, T));
    expect(rep.body).toMatchObject({ untrusted: true, total: 2 });
    expect((rep.body.reports as unknown[]).length).toBe(1);
  });
  test("unknown node 404, bad name 400, bad limit 400", async () => {
    seed(["noc"]);
    expect((await call(req("GET", "/api/nodes/ghost/status", undefined, T))).status).toBe(404);
    expect((await call(req("GET", "/api/nodes/-bad/reports", undefined, T))).status).toBe(400);
    expect((await call(req("GET", "/api/nodes/noc/reports?limit=101", undefined, T))).status).toBe(400);
  });
  test("reports page: default limit 5, offset/next, status, kind and counts; bad params are 400", async () => {
    seed(["noc"]);
    const d = openNodesDb();
    for (let i = 0; i < 6; i++) d.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt) VALUES (?,?,?,'ask','T','','[]',?,?)", [`k${i}`, "noc", 10 + i, 10 + i, 10 + i]);
    d.close();
    const first = (await call(req("GET", "/api/nodes/noc/reports", undefined, T))).body;
    expect(first).toMatchObject({ total: 8, unread: 8, next: 5, byKind: { blocker: 2, ask: 6 } });
    expect((first.reports as unknown[]).length).toBe(5);
    const rest = (await call(req("GET", "/api/nodes/noc/reports?offset=5&kind=ask", undefined, T))).body;
    expect(rest).toMatchObject({ total: 6, next: null });
    expect((rest.reports as unknown[]).length).toBe(1);
    expect((await call(req("POST", "/api/nodes/noc/ack", { ids: ["a"] }))).status).toBe(200);
    expect((await call(req("GET", "/api/nodes/noc/reports?status=all&limit=100", undefined, T))).body).toMatchObject({ total: 8, unread: 7 });
    for (const q of ["limit=0", "limit=101", "offset=-1", "status=done", "kind=nope"]) expect((await call(req("GET", `/api/nodes/noc/reports?${q}`, undefined, T))).status).toBe(400);
  });
  test("a malformed percent-escape in the name is 400, not 500", async () => {
    expect((await call(req("GET", "/api/nodes/%E0%A4%A/status", undefined, T))).status).toBe(400);
    expect((await call(req("DELETE", "/api/nodes/%zz"))).status).toBe(400);
  });
  test("an agent caller may read status and reports, and a read never writes", async () => {
    seed(["noc"]);
    for (const path of ["/api/nodes", "/api/nodes/noc/status", "/api/nodes/noc/reports"]) {
      const r = req("GET", path, undefined, T);
      markActor(r, "manager:abc");
      expect((await call(r)).status).toBe(200);
    }
    expect(sshCalls.map((c) => c[1])).toEqual(["status"]);
    expect(unackedOf("noc")).toBe(2);
  });
  test("a read without the token or through a proxy is 403", async () => {
    expect((await call(req("GET", "/api/nodes"))).status).toBe(403);
    expect((await call(req("GET", "/api/nodes", undefined, { ...T, "x-forwarded-for": "10.0.0.2" }))).status).toBe(401); // the access gate: a proxied request must pair first
  });
});

describe("writes", () => {
  test("add runs status and join, answers 201 with the node and warning", async () => {
    const r = await call(req("POST", "/api/nodes", { name: "noc", alias: "noc-1" }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ node: { name: "noc", alias: "noc-1" }, warning: null });
    expect(sshCalls.map((c) => c[1])).toEqual(["status", "join"]);
  });
  test("add validates the body, the alias and duplicates", async () => {
    expect((await call(req("POST", "/api/nodes", { name: "x" }))).status).toBe(400);
    expect((await call(req("POST", "/api/nodes", { name: "x", alias: "-oFoo" }))).status).toBe(400);
    seed(["noc"]);
    expect((await call(req("POST", "/api/nodes", { name: "noc", alias: "n" }))).status).toBe(409);
    answer = (r) => { if (r[1] === "join") seed(["race"]); return r[1] === "status" ? { stdout: STATUS } : {}; };
    expect((await call(req("POST", "/api/nodes", { name: "race", alias: "r-1" }))).status).toBe(409);
  });
  test("attended, ack ids, ack all (scoped to that node), delete", async () => {
    seed(["n1", "n2"]);
    expect((await call(req("POST", "/api/nodes/n1/attended", { on: true }))).body).toEqual({ name: "n1", attended: true });
    expect(sshCalls.at(-1)).toEqual(["nodes", "attended", "on"]);
    expect((await call(req("POST", "/api/nodes/n1/attended", { on: "yes" }))).status).toBe(400);
    expect((await call(req("POST", "/api/nodes/n1/ack", { ids: ["a"] }))).body).toEqual({ acked: 1 });
    expect((await call(req("POST", "/api/nodes/n1/ack", { all: true }))).body).toEqual({ acked: 1 });
    expect(unackedOf("n2")).toBe(2);
    expect((await call(req("POST", "/api/nodes/n1/ack", { ids: [] }))).status).toBe(400);
    expect((await call(req("DELETE", "/api/nodes/n1"))).body).toMatchObject({ removed: "n1" });
    expect(rows()).toEqual(["n2"]);
    expect((await call(req("DELETE", "/api/nodes/ghost"))).status).toBe(404);
  });
  test("a write without the token or through a proxy is 403 and changes nothing", async () => {
    seed(["n1"]);
    const noToken = req("DELETE", "/api/nodes/n1", undefined, { "x-cm-token": "" });
    expect((await call(noToken)).status).toBe(403);
    expect((await call(req("DELETE", "/api/nodes/n1", undefined, { "x-forwarded-for": "10.0.0.2" }))).status).toBe(401);
    expect(rows()).toEqual(["n1"]);
    expect(sshCalls).toEqual([]);
  });
  test("an agent caller is refused on every write: no ssh, no row change", async () => {
    seed(["n1"]);
    const agent = (method: string, path: string, body?: unknown) => { const r = req(method, path, body); markActor(r, "manager:abc"); return r; };
    for (const r of [agent("POST", "/api/nodes", { name: "new", alias: "new-1" }), agent("DELETE", "/api/nodes/n1"), agent("POST", "/api/nodes/n1/attended", { on: true }), agent("POST", "/api/nodes/n1/ack", { all: true })]) {
      expect((await call(r)).status).toBe(403);
    }
    expect(sshCalls).toEqual([]);
    expect(rows()).toEqual(["n1"]);
    expect(unackedOf("n1")).toBe(2);
  });
});
