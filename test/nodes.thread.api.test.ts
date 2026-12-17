import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import type { NodeThread } from "../src/nodes/nodes.thread.types.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T = { "x-cm-token": TOKEN };
const get = async (path: string) => call(req("GET", `/api/nodes/noc/thread${path}`, undefined, T));
const thread = async (path = "") => (await get(path)).body as unknown as NodeThread;

const report = (d: ReturnType<typeof openNodesDb>, id: string, kind: string, at: number, node = "noc", label: string | null = "build mgr", thread: string | null = "t1") =>
  d.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,label,thread) VALUES (?,?,NULL,?,?,?,'[]',?,?,?,?)", [id, node, kind, `title ${id}`, `body ${id}`, at, at, label, thread]);
const reply = (d: ReturnType<typeof openNodesDb>, id: string, at: number, byOwner = 0) =>
  d.run("INSERT INTO replies (id,node,thread,fromLabel,machine,text,byOwner,at) VALUES (?,'noc','t1','laptop mgr','lap',?,?,?)", [id, `text ${id}`, byOwner, at]);

beforeEach(() => {
  h.db = openDb();
  const d = openNodesDb();
  d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES ('noc','noc-ssh',1,'streaming')");
  d.run("INSERT INTO nodes (name, alias, addedAt, state) VALUES ('other','o-ssh',1,'streaming')");
  report(d, "r1", "progress", 100);
  reply(d, "p1", 200);
  report(d, "r2", "ask", 300);
  reply(d, "p2", 400, 1);
  report(d, "r3", "done", 500);
  report(d, "x1", "done", 250, "other");
  d.close();
});
afterEach(() => h.db.close());

describe("GET /api/nodes/_principal/thread (a node's side)", () => {
  const principalGet = async (q = "") => call(req("GET", `/api/nodes/_principal/thread${q}`, undefined, T));
  const seedNode = () => {
    joinRole("office", { id: "p1", name: "bip laptop" }, 1);
    const d = openNodesDb();
    const out = (id: string, kind: string, at: number, thread: string | null = "t1") => d.run("INSERT INTO outbox (id,v,kind,title,body,createdAt,label,thread) VALUES (?,1,?,?,?,?,'office mgr',?)", [id, kind, `title ${id}`, `body ${id}`, at, thread]);
    const inn = (id: string, at: number) => d.run("INSERT INTO inbound (id,thread,fromLabel,machine,title,text,receivedAt) VALUES (?,'t1','bip laptop','laptop',?,?,?)", [id, `Re ${id}`, `text ${id}`, at]);
    out("o1", "ask", 100); inn("i1", 200); out("o2", "done", 300); inn("i2", 400);
    d.close();
  };
  test("a machine that is not a node has no principal and no messages", async () => {
    expect((await principalGet()).body).toMatchObject({ principal: null, messages: [], next: null });
  });
  test("merges the node's reports and the laptop's messages, oldest first, both directions", async () => {
    seedNode();
    const b = (await principalGet()).body as unknown as { principal: string } & NodeThread;
    expect(b.principal).toBe("bip laptop");
    expect(b.messages.map((m) => m.id)).toEqual(["o1", "i1", "o2", "i2"]);
    expect(b.messages[0]).toMatchObject({ dir: "in", kind: "ask", title: "title o1", from: "office mgr" });
    expect(b.messages[1]).toMatchObject({ dir: "out", kind: "reply", title: "Re i1", body: "text i1", from: "bip laptop" });
  });
  test("unthreaded progress and done are left out; an ask, a threaded report and one the laptop answered stay", async () => {
    seedNode();
    const d = openNodesDb();
    d.run("INSERT INTO outbox (id,v,kind,title,body,createdAt,label) VALUES ('u1',1,'progress','p','',150,'m'), ('u2',1,'done','d','',160,'m'), ('u3',1,'ask','a','',170,'m'), ('t9',1,'done','answered','',180,'m')");
    d.run("INSERT INTO inbound (id,thread,fromLabel,machine,title,text,receivedAt) VALUES ('i9','t9','bip laptop','laptop','Re','ok',185)");
    d.close();
    const ids = ((await principalGet()).body as unknown as NodeThread).messages.map((m) => m.id);
    expect(ids).toEqual(["o1", "u3", "t9", "i9", "i1", "o2", "i2"]);
  });
  test("pages with the same cursor and limit rules", async () => {
    seedNode();
    const first = (await principalGet("?limit=3")).body as unknown as NodeThread;
    expect(first.messages.map((m) => m.id)).toEqual(["i1", "o2", "i2"]);
    expect(first.next).toBe("200:i1");
    const second = (await principalGet(`?limit=3&before=${encodeURIComponent(first.next!)}`)).body as unknown as NodeThread;
    expect(second.messages.map((m) => m.id)).toEqual(["o1"]);
    expect(second.next).toBeNull();
    expect((await principalGet("?limit=0")).status).toBe(400);
    expect((await principalGet("?before=zzz")).status).toBe(400);
  });
  test("other paths under the word are 404, and the token is still required", async () => {
    expect((await call(req("GET", "/api/nodes/_principal/reports", undefined, T))).status).toBe(404);
    expect((await call(req("GET", "/api/nodes/_principal/thread"))).status).not.toBe(200);
  });
});

describe("GET /api/nodes/<name>/thread", () => {
  test("merges reports and replies of that node only, oldest first", async () => {
    const r = await get("");
    expect(r.status).toBe(200);
    const t = r.body as unknown as NodeThread;
    expect(t.untrusted).toBe(true);
    expect(t.messages.map((m) => m.id)).toEqual(["r1", "p1", "r2", "p2", "r3"]);
    expect(t.next).toBeNull();
  });
  test("both directions carry their fields", async () => {
    const m = (await thread()).messages;
    expect(m[0]).toMatchObject({ dir: "in", kind: "progress", title: "title r1", body: "body r1", from: "build mgr", at: 100 });
    expect(m[1]).toMatchObject({ dir: "out", kind: "reply", title: "", body: "text p1", from: "laptop mgr", byOwner: false });
    expect(m[3]).toMatchObject({ dir: "out", byOwner: true });
  });
  test("a report without a label is from the node", async () => {
    const d = openNodesDb();
    report(d, "r9", "alert", 900, "noc", null);
    d.close();
    const last = (await thread()).messages.at(-1)!;
    expect(last).toMatchObject({ id: "r9", kind: "alert", from: "noc" });
  });
  test("pages newest first with a cursor, no gap and no repeat", async () => {
    const first = await thread("?limit=2");
    expect(first.messages.map((m) => m.id)).toEqual(["p2", "r3"]);
    expect(first.next).toBe("400:p2");
    const second = await thread(`?limit=2&before=${encodeURIComponent(first.next!)}`);
    expect(second.messages.map((m) => m.id)).toEqual(["p1", "r2"]);
    const third = await thread(`?limit=2&before=${encodeURIComponent(second.next!)}`);
    expect(third.messages.map((m) => m.id)).toEqual(["r1"]);
    expect(third.next).toBeNull();
  });
  test("messages at the same time are ordered by id and paged without loss", async () => {
    const d = openNodesDb();
    report(d, "s-a", "done", 600); reply(d, "s-b", 600); report(d, "s-c", "done", 600);
    d.close();
    const first = await thread("?limit=2");
    const second = await thread(`?limit=2&before=${encodeURIComponent(first.next!)}`);
    expect(first.messages.map((m) => m.id)).toEqual(["s-b", "s-c"]);
    expect(first.next).toBe("600:s-b");
    expect(second.messages.map((m) => m.id)).toEqual(["r3", "s-a"]);
  });
  test("unthreaded progress and done are left out; an ask, a threaded report and one with a reply stay", async () => {
    const d = openNodesDb();
    report(d, "u1", "progress", 110, "noc", "m", null);
    report(d, "u2", "done", 120, "noc", "m", null);
    report(d, "u3", "ask", 130, "noc", "m", null);
    report(d, "t9", "done", 140, "noc", "m", null);
    d.run("INSERT INTO replies (id,node,thread,fromLabel,machine,text,byOwner,at) VALUES ('p9','noc','t9','laptop mgr','lap','ok',0,150)");
    d.close();
    const ids = (await thread()).messages.map((m) => m.id);
    expect(ids).toEqual(["r1", "u3", "t9", "p9", "p1", "r2", "p2", "r3"]);
  });
  test("bad limit or cursor is 400, an unknown node 404", async () => {
    expect((await get("?limit=0")).status).toBe(400);
    expect((await get("?limit=201")).status).toBe(400);
    expect((await get("?before=nope")).status).toBe(400);
    expect((await call(req("GET", "/api/nodes/ghost/thread", undefined, T))).status).toBe(404);
  });
});
