import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HostCallError } from "../src/host/host.client.ts";
import { authorKind, authorName, cleanAuthor } from "../src/notes/notes.author.ts";
import { openNotesIndex, queryNotes, refresh } from "../src/notes/notes.index.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { parseNote, renderNote } from "../src/notes/notes.parse.ts";
import { confine } from "../src/notes/notes.paths.ts";
import { createNote, restoreVersion, saveNote, versionsOf } from "../src/notes/notes.store.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeNotesModule, type NotesHostCaller } from "../src/server/notes.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date(Date.UTC(2026, 11, 18, 10, 0, 0));
const PORT = 5759; // only in the Origin header: nothing listens
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const H = { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" };

describe("author strings", () => {
  test("only the known actor forms are kept; a label rides along, cut to size", () => {
    expect(cleanAuthor("owner")).toBe("owner");
    expect(cleanAuthor("manager:abc-123")).toBe("manager:abc-123");
    expect(cleanAuthor("worker:coder@abc")).toBe("worker:coder@abc");
    expect(cleanAuthor("device:0a1b Bip's phone\nx")).toBe("device:0a1b Bip's phone x");
    expect(cleanAuthor(`device:0a1b ${"n".repeat(200)}`)!.length).toBe("device:0a1b ".length + 60);
    for (const bad of ["", "root", "manager:", "manager:a/b", "worker:coder", 5, undefined]) expect(cleanAuthor(bad)).toBeUndefined();
  });
  test("kinds and names: you, a device, a manager's call name, a worker of a manager, unknown", () => {
    const names = (s: string) => (s === "abc" ? "parrot" : undefined);
    expect([authorKind("owner"), authorKind("device:01 Phone"), authorKind("manager:abc"), authorKind("worker:coder@abc"), authorKind(undefined)]).toEqual(["me", "me", "managers", "workers", null]);
    expect(authorName("owner", names)).toBe("You");
    expect(authorName("device:0a1b Phone", names)).toBe("Phone (device)");
    expect(authorName("manager:abc", names)).toBe("parrot");
    expect(authorName("manager:zzzzzzzzzz", names)).toBe("manager zzzzzzzz");
    expect(authorName("worker:coder@abc", names)).toBe("coder of parrot");
    expect(authorName(undefined, names)).toBe("Unknown");
  });
});

describe("front matter", () => {
  const header = { id: "abc123def456", title: "T", template: "none" as const, tags: [], pinned: false, created: "c", updated: "u" };
  test("created_by / updated_by round-trip and are written only when known", () => {
    const text = renderNote({ ...header, createdBy: "owner", updatedBy: "manager:abc" }, "body");
    expect(text).toContain("created_by: owner\nupdated_by: manager:abc\n---");
    expect(parseNote(text)!.header).toMatchObject({ createdBy: "owner", updatedBy: "manager:abc" });
    expect(renderNote(header, "body")).not.toContain("_by:");
  });
  test("an old note has no author, and a made-up one is dropped (shown as Unknown)", () => {
    expect(parseNote("---\nid: abc123def456\ntitle: Old\n---\nx")!.header.createdBy).toBeUndefined();
    expect(parseNote("---\nid: abc123def456\ncreated_by: admin\n---\nx")!.header.createdBy).toBeUndefined();
  });
});

describe("store and index", () => {
  test("a save sets updatedBy, keeps createdBy, and versions keep the authors of their time; restoring is the restorer's edit", () => {
    const n = createNote({ title: "A", body: "one", by: "owner" }, NOW);
    expect(n).toMatchObject({ createdBy: "owner", updatedBy: "owner" });
    const loc = { project: n.project, file: n.path };
    const t1 = NOW.getTime() + 1000;
    const edited = saveNote(loc, { body: "two" }, { now: t1, by: "manager:abc" });
    expect(edited).toMatchObject({ createdBy: "owner", updatedBy: "manager:abc" });
    // A host write without a caller (an item's task number) leaves the last editor.
    expect(saveNote(loc, { body: "three" }, { now: t1 + 120_000 })).toMatchObject({ updatedBy: "manager:abc" });
    const [newest, older] = versionsOf(loc.project, n.id);
    expect(readFileSync(confine(loc.project, [".history", n.id, `${newest!.ts}.md`]), "utf8")).toContain("updated_by: manager:abc");
    expect(readFileSync(confine(loc.project, [".history", n.id, `${older!.ts}.md`]), "utf8")).toContain("updated_by: owner");
    const back = restoreVersion(loc, n.id, older!.ts, { now: t1 + 240_000, by: "worker:coder@abc" });
    expect(back).toMatchObject({ body: "one", createdBy: "owner", updatedBy: "worker:coder@abc" });
  });
  test("the list filters by kind and by one author, and names every author of the scope", () => {
    const ix = openNotesIndex({ path: join(process.env.CLAUDE_MANAGER_HOME!, "authors.db"), fts: false });
    const mine = createNote({ title: "Mine", by: "owner" }, NOW);
    const phone = createNote({ title: "Phone", by: "device:0a1b Phone" }, NOW);
    const mgr = createNote({ title: "Manager", by: "manager:abc" }, NOW);
    const wrk = createNote({ title: "Worker", by: "worker:coder@abc" }, NOW);
    const old = createNote({ title: "Old" }, NOW);
    refresh(ix);
    const ids = (a: Parameters<typeof queryNotes>[1]) => queryNotes(ix, a).items.map((i) => i.id).sort();
    expect(ids({ by: "me" })).toEqual([mine.id, phone.id].sort());
    expect(ids({ by: "managers" })).toEqual([mgr.id]);
    expect(ids({ by: "workers" })).toEqual([wrk.id]);
    expect(ids({ author: "device:0a1b" })).toEqual([phone.id]);
    expect(ids({})).toContain(old.id);
    const page = queryNotes(ix, {});
    expect(page.authors).toEqual(["device:0a1b Phone", "manager:abc", "owner", "worker:coder@abc"]);
    expect(page.items.find((i) => i.id === old.id)!.createdBy).toBeUndefined();
  });
  test("an index from before authors gets the columns and is read again from the files", () => {
    const path = join(process.env.CLAUDE_MANAGER_HOME!, "legacy.db");
    const n = createNote({ title: "Legacy", by: "manager:abc" }, NOW);
    const db = new Database(path);
    db.run(`CREATE TABLE notes (id TEXT PRIMARY KEY, project TEXT NOT NULL, path TEXT NOT NULL, title TEXT NOT NULL, tags TEXT NOT NULL, body TEXT NOT NULL,
      pinned INTEGER NOT NULL, template TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL)`);
    db.run("INSERT INTO notes VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [n.id, n.project, n.path, n.title, "", n.body, 0, "none", n.created, n.updated, 0, 0]);
    db.close();
    const ix = openNotesIndex({ path, fts: false });
    refresh(ix);
    expect(queryNotes(ix, { by: "managers" }).items.map((i) => i.id)).toEqual([n.id]);
  });
});

describe("the API sets the author from the caller", () => {
  function setup() {
    const host = startNotes({ log: () => undefined, tasks: null, index: openNotesIndex({ path: join(process.env.CLAUDE_MANAGER_HOME!, "api.db"), fts: false }), everyMs: 3_600_000 });
    const sent: { verb: string; args: unknown }[] = [];
    const call: NotesHostCaller = async (req) => {
      sent.push(req);
      try {
        return await (host.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[req.verb]!(req.args, {});
      } catch (e) {
        throw new HostCallError((e as Error).message, 400);
      }
    };
    return { mod: makeNotesModule(call), sent, host };
  }
  const write = (mod: ReturnType<typeof setup>["mod"], method: string, path: string, body: unknown, actor?: string, h: Record<string, string> = {}) => {
    const req = new Request(`${BASE}${path}`, { method, headers: { ...H, ...h }, body: JSON.stringify(body) });
    if (actor) markActor(req, actor);
    return mod.write(req, undefined as never, path, RW, PORT);
  };
  type Reply = { note: { id: string; createdBy?: string; updatedBy?: string } };

  test("the owner's page here is You, a terminal is You, a manager session is that manager; a `by` in the body is ignored", async () => {
    const { mod, sent, host } = setup();
    const made = (await (await write(mod, "POST", "/api/notes", { title: "Page", by: "manager:evil" })).json()) as Reply;
    expect(made.note).toMatchObject({ createdBy: "owner", updatedBy: "owner" });
    const cli = (await (await write(mod, "POST", "/api/notes", { title: "Terminal" }, "cli")).json()) as Reply;
    expect(cli.note.createdBy).toBe("owner");
    const edited = (await (await write(mod, "PUT", `/api/notes/${made.note.id}`, { body: "x", by: "owner" }, "manager:abc123", { "if-match": "*" })).json()) as Reply;
    expect(edited.note).toMatchObject({ createdBy: "owner", updatedBy: "manager:abc123" });
    const pinned = (await (await write(mod, "POST", `/api/notes/${made.note.id}/pin`, { pinned: true }, "manager:def456")).json()) as Reply;
    expect(pinned.note.updatedBy).toBe("manager:def456");
    expect(sent.filter((s) => s.verb === "notes.create").map((s) => (s.args as { by?: string }).by)).toEqual(["owner", "owner"]);
    host.dispose();
  });
  test("the list takes by and author, and refuses unknown values", async () => {
    const { mod, host } = setup();
    await write(mod, "POST", "/api/notes", { title: "By a manager" }, "manager:abc123");
    const get = (q: string) => mod.read(undefined as never, new URL(`${BASE}/api/notes${q}`), new Request(`${BASE}/api/notes${q}`, { headers: { "x-cm-token": TOKEN } }), RW)! as Promise<Response>;
    const r = (await (await get("?by=managers")).json()) as { items: { title: string }[]; authors: string[] };
    expect(r.items.map((i) => i.title)).toEqual(["By a manager"]);
    expect(r.authors).toContain("manager:abc123");
    expect(((await (await get("?author=manager:abc123")).json()) as { total: number }).total).toBe(1);
    expect((await get("?by=robots")).status).toBe(400);
    expect((await get("?author=root")).status).toBe(400);
    host.dispose();
  });
});
