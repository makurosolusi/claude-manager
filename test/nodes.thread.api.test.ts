import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import type { NodeThread } from "../src/nodes/nodes.thread.types.ts";
import { call, h, req, TOKEN } from "./managers.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T = { "x-cm-token": TOKEN };
const get = async (path: string) => call(req("GET", `/api/nodes/noc/thread${path}`, undefined, T));
const thread = async (path = "") => (await get(path)).body as unknown as NodeThread;

const report = (d: ReturnType<typeof openNodesDb>, id: string, kind: string, at: number, node = "noc", label: string | null = "build mgr") =>
  d.run("INSERT INTO inbox (id,node,rowid,kind,title,body,refs,createdAt,receivedAt,label) VALUES (?,?,NULL,?,?,?,'[]',?,?,?)", [id, node, kind, `title ${id}`, `body ${id}`, at, at, label]);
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
  test("bad limit or cursor is 400, an unknown node 404", async () => {
    expect((await get("?limit=0")).status).toBe(400);
    expect((await get("?limit=201")).status).toBe(400);
    expect((await get("?before=nope")).status).toBe(400);
    expect((await call(req("GET", "/api/nodes/ghost/thread", undefined, T))).status).toBe(404);
  });
});
