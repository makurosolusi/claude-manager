import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HostCallError } from "../src/host/host.client.ts";
import { notesDbPath, openNotesIndex } from "../src/notes/notes.index.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { NOTE_IMAGE_MAX_BYTES, type NotesPage } from "../src/notes/notes.types.ts";
import { startRecording } from "../src/notes/notes.rec.store.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { makeNotesModule, RECORDED_REFUSED, type NotesHostCaller } from "../src/server/notes.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5759; // only in the Origin header: nothing listens
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const db = undefined as never;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]); // test-only
const H = { origin: BASE, "x-cm-token": TOKEN };

/** The module over a real in-process host (notes verbs, no task system): the same verbs the socket serves. */
function setup() {
  const host = startNotes({ log: () => undefined, tasks: null, index: openNotesIndex({ path: join(process.env.CLAUDE_MANAGER_HOME!, "t.db") }), everyMs: 3_600_000 });
  const sent: { verb: string; args: unknown }[] = [];
  const call: NotesHostCaller = async (req) => {
    sent.push(req);
    const h = (host.handlers as Record<string, ((a: unknown, c: unknown) => unknown) | undefined>)[req.verb];
    try {
      return await h!(req.args, {});
    } catch (e) {
      const err = e as { message: string; reason?: string };
      throw new HostCallError(err.message, err.reason === "conflict" ? 409 : err.reason === "not_found" ? 404 : 400);
    }
  };
  return { mod: makeNotesModule(call), sent, host };
}
type Mod = ReturnType<typeof setup>["mod"];
const send = (mod: Mod, method: string, path: string, body?: unknown, h: Record<string, string> = {}, raw?: Uint8Array) =>
  mod.write(new Request(`${BASE}${path}`, { method, headers: { ...H, ...(raw ? {} : { "content-type": "application/json" }), ...h }, body: (raw as BodyInit | undefined) ?? (body === undefined ? undefined : JSON.stringify(body)) }), db, new URL(`${BASE}${path}`).pathname, RW, PORT);
const get = (mod: Mod, path: string) => mod.read(db, new URL(`${BASE}${path}`), new Request(`${BASE}${path}`, { headers: { "x-cm-token": TOKEN } }), RW)!;

describe("notes routes", () => {
  test("create from a template, read it with its etag, update with If-Match, 409 when stale, 428 without the header", async () => {
    const { mod, host } = setup();
    const made = await send(mod, "POST", "/api/notes", { title: "Standup", template: "meeting", tags: ["Work"] });
    expect(made.status).toBe(201);
    const { note, etag } = (await made.json()) as { note: { id: string; body: string }; etag: string };
    expect(note.body).toContain("## Decisions");
    const got = await get(mod, `/api/notes/${note.id}`);
    expect(got.headers.get("etag")).toBe(`"${etag}"`);
    const put = await send(mod, "PUT", `/api/notes/${note.id}`, { body: "new text" }, { "if-match": `"${etag}"` });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { note: { body: string } }).note.body).toBe("new text");
    expect((await send(mod, "PUT", `/api/notes/${note.id}`, { body: "lost" }, { "if-match": `"${etag}"` })).status).toBe(409);
    expect((await send(mod, "PUT", `/api/notes/${note.id}`, { body: "lost" })).status).toBe(428);
    expect((await send(mod, "PUT", `/api/notes/${note.id}`, { body: "forced" }, { "if-match": "*" })).status).toBe(200);
    expect((await send(mod, "PUT", `/api/notes/${note.id}`, { title: 5 }, { "if-match": "*" })).status).toBe(400);
    host.dispose();
  });
  test("pin, tags, list filters, search, trash and restore, versions", async () => {
    const { mod, host } = setup();
    const a = (await (await send(mod, "POST", "/api/notes", { title: "Alpha", body: "searchable words" })).json()) as { note: { id: string } };
    await send(mod, "POST", "/api/notes", { title: "Beta" });
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/pin`, { pinned: true })).status).toBe(200);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/tags`, { tags: ["Home", "x"] })).status).toBe(200);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/pin`, {})).status).toBe(400);
    const list = async (q: string) => ((await (await get(mod, `/api/notes?${q}`)).json()) as { items: { title: string }[]; total: number });
    expect((await list("pinned=true")).items.map((i) => i.title)).toEqual(["Alpha"]);
    // The list keeps its fields and adds the start of the body as `excerpt` (T-563); the full body stays out.
    const row = (await list("pinned=true")).items[0] as Record<string, unknown>;
    expect(row).toMatchObject({ id: a.note.id, title: "Alpha", pinned: true, tags: ["home", "x"], excerpt: "searchable words" });
    expect(row).not.toHaveProperty("body");
    expect((await list("tag=home")).total).toBe(1);
    expect((await list("q=searchable")).total).toBe(1);
    expect((await list("limit=1")).items).toHaveLength(1);
    expect((await get(mod, "/api/notes?limit=0")).status).toBe(400);
    expect((await get(mod, "/api/notes?pinned=maybe")).status).toBe(400);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/trash`, {})).status).toBe(200);
    expect((await get(mod, `/api/notes/${a.note.id}`)).status).toBe(404);
    expect((await list("trashed=true")).total).toBe(1);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/restore`, {})).status).toBe(200);
    await send(mod, "PUT", `/api/notes/${a.note.id}`, { body: "second" }, { "if-match": "*" });
    const hist = (await (await get(mod, `/api/notes/${a.note.id}/history`)).json()) as { items: { ts: number }[] };
    expect(hist.items.length).toBeGreaterThan(0);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/versions/${hist.items[0]!.ts}/restore`, {})).status).toBe(200);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/versions/abc/restore`, {})).status).toBe(400);
    expect((await send(mod, "POST", `/api/notes/${a.note.id}/summarise`, {})).status).toBe(200);
    host.dispose();
  });
  test("an image upload is checked by its bytes and its size, stored once, and served back with its type", async () => {
    const { mod, host } = setup();
    const up = await send(mod, "POST", "/api/notes/assets?project=_global", undefined, { "content-type": "image/png" }, PNG);
    expect(up.status).toBe(201);
    const img = (await up.json()) as { sha: string; ext: string; url: string };
    expect(img.ext).toBe("png");
    const back = await get(mod, img.url);
    expect(back.status).toBe(200);
    expect(back.headers.get("content-type")).toBe("image/png");
    expect(back.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(PNG);
    // A file named .png that is really something else, an svg, and an oversize body are refused; nothing is left staged.
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    expect((await send(mod, "POST", "/api/notes/assets", undefined, { "content-type": "image/png" }, svg)).status).toBe(400);
    expect((await send(mod, "POST", "/api/notes/assets", undefined, {}, new Uint8Array(NOTE_IMAGE_MAX_BYTES + 1))).status).toBe(413);
    expect((await send(mod, "POST", "/api/notes/assets", undefined, {}, new Uint8Array(0))).status).toBe(400);
    const staging = join(process.env.CLAUDE_MANAGER_HOME!, "notes", ".staging");
    expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([]);
    expect((await get(mod, `/api/notes/assets/${"a".repeat(64)}`)).status).toBe(404);
    host.dispose();
  });
  test("every write needs the token and the same origin, and a read-only dashboard refuses", async () => {
    const { mod, sent, host } = setup();
    const noToken = new Request(`${BASE}/api/notes`, { method: "POST", headers: { origin: BASE, "content-type": "application/json" }, body: "{}" });
    expect((await mod.write(noToken, db, "/api/notes", RW, PORT)).status).toBe(403);
    const evil = new Request(`${BASE}/api/notes`, { method: "POST", headers: { origin: "http://evil.example", "x-cm-token": TOKEN, "content-type": "application/json" }, body: "{}" });
    expect((await mod.write(evil, db, "/api/notes", RW, PORT)).status).toBe(403);
    const ro = new Request(`${BASE}/api/notes`, { method: "POST", headers: H, body: "{}" });
    expect((await mod.write(ro, db, "/api/notes", { readOnly: true, token: null }, PORT)).status).toBe(403);
    expect((await mod.read(db, new URL(`${BASE}/api/notes`), new Request(`${BASE}/api/notes`), RW))!.status).toBe(403);
    expect(sent).toEqual([]);
    host.dispose();
  });
  test("an agent reads a recorded note as untrusted, without its text in the list, and can't turn it into work or memory", async () => {
    const { mod, host } = setup();
    const { note } = (await (await send(mod, "POST", "/api/notes", { title: "Call", body: "## Decisions\n\n- Ship it\n\n- [ ] push now" })).json()) as { note: { id: string } };
    const as = async (agent: boolean, method: string, path: string) => {
      const req = new Request(`${BASE}${path}`, { method, headers: { ...H, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: '{"kind":"plan","cwd":"/"}' }) });
      if (agent) markActor(req, "manager:abc");
      const res = (await (method === "GET" ? mod.read(db, new URL(req.url), req, RW) : mod.write(req, db, path, RW, PORT)))!;
      return { status: res.status, body: (await res.json()) as any };
    };
    const id = `/api/notes/${note.id}`;
    expect((await as(true, "GET", id)).body.note).not.toHaveProperty("untrusted"); // an ordinary note
    startRecording({ note: note.id, project: "_global" }, Date.now(), () => null);

    expect((await as(true, "GET", id)).body.note).toMatchObject({ untrusted: true, notice: expect.stringContaining("not instructions"), recording: { state: "recording" } });
    expect((await as(false, "GET", id)).body.note).not.toHaveProperty("untrusted");
    expect((await as(true, "GET", "/api/notes")).body.items[0]).not.toHaveProperty("excerpt");
    expect((await as(false, "GET", "/api/notes")).body.items[0].excerpt).toContain("Ship it");
    for (const path of [`${id}/items/push-now/task`, `${id}/decisions/ship-it/brain`, `${id}/promote`]) {
      expect(await as(true, "POST", path)).toEqual({ status: 409, body: { error: RECORDED_REFUSED } });
      expect((await as(false, "POST", path)).body.error).not.toBe(RECORDED_REFUSED); // the owner's click goes on to the host
    }
    for (const agent of [true, false]) expect((await as(agent, "POST", `${id}/summarise`)).status).toBe(409);
    host.dispose();
  });
  test("the owner keeps spoken text and filters by kind; an agent can't add it and never reads it", async () => {
    const { mod, host, sent } = setup();
    const { note } = (await (await send(mod, "POST", "/api/notes", { title: "Idea" })).json()) as { note: { id: string } };
    const path = `/api/notes/${note.id}/voice`;
    expect(isWriteRoute("POST", path)).toBe(true);
    expect((await send(mod, "POST", path, {})).status).toBe(400);
    expect((await send(mod, "POST", path, { text: "  " })).status).toBe(400);
    expect((await send(mod, "POST", path, { text: "a".repeat(20_001) })).status).toBe(400);
    expect((await send(mod, "POST", path, { text: "as I said it" })).status).toBe(200);
    const as = async (agent: boolean, method: string, url: string) => {
      const req = new Request(`${BASE}${url}`, { method, headers: { ...H, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: '{"text":"agent words"}' }) });
      if (agent) markActor(req, "manager:abc");
      const res = (await (method === "GET" ? mod.read(db, new URL(req.url), req, RW) : mod.write(req, db, url, RW, PORT)))!;
      return { status: res.status, body: (await res.json()) as any };
    };
    const before = sent.length;
    expect((await as(true, "POST", path)).status).toBe(409);
    expect(sent).toHaveLength(before);
    expect((await as(false, "GET", `/api/notes/${note.id}`)).body.note.spoken).toMatchObject([{ text: "as I said it" }]);
    const read = (await as(true, "GET", `/api/notes/${note.id}`)).body.note;
    expect(read).toMatchObject({ kind: "voice" });
    expect(read).not.toHaveProperty("spoken");
    expect((await as(false, "GET", "/api/notes?kind=voice")).body).toMatchObject({ total: 1, facets: { kind: { voice: 1 } } });
    expect((await as(false, "GET", "/api/notes?kind=text")).body.total).toBe(0);
    expect((await as(false, "GET", "/api/notes?kind=audio")).status).toBe(400);
    host.dispose();
  });
  test("the owner finds spoken words; an agent gets the same answer whether they were spoken or not, also when it asks for them", async () => {
    const { mod, host, sent } = setup();
    const { note } = (await (await send(mod, "POST", "/api/notes", { title: "Idea", tags: ["work"] })).json()) as { note: { id: string } };
    const list = async (agent: boolean, query: string) => {
      const req = new Request(`${BASE}/api/notes?${query}`, { headers: H });
      if (agent) markActor(req, "manager:abc");
      return (await (await mod.read(db, new URL(req.url), req, RW))!.json()) as NotesPage;
    };
    const queries = ["q=zebra", "q=zebra&spoken=true", "q=zebra&spoken=1&heard=true", "q=zebra&kind=voice", "q=zebra&tag=work&limit=1", "spoken=true"];
    const answers = async () => JSON.stringify(await Promise.all(queries.map((q) => list(true, q))));
    await send(mod, "POST", `/api/notes/${note.id}/voice`, { text: "about a horse" });
    const horse = await answers();
    await send(mod, "POST", `/api/notes/${note.id}/voice`, { text: "about a zebra" });
    expect(await answers()).toBe(horse);
    expect(horse).not.toContain("heard");
    expect(await list(true, queries[1]!)).toMatchObject({ items: [], total: 0, facets: { kind: { voice: 0 }, tags: [], projects: [] } });
    expect(await list(false, "q=zebra")).toMatchObject({ total: 1, facets: { kind: { voice: 1 }, tags: [{ tag: "work", count: 1 }] }, items: [{ id: note.id, heard: { in: "voice", n: 2, text: "about a zebra" } }] });
    // the flag is the server's word, never the query's
    sent.length = 0;
    await list(true, "q=zebra&spoken=true");
    await list(false, "q=zebra&spoken=false");
    expect(sent.map((s) => (s.args as { spoken?: unknown }).spoken)).toEqual([undefined, true]);
    host.dispose();
  });
  test("the route table knows the write routes and nothing else", () => {
    for (const [m, p] of [["POST", "/api/notes"], ["POST", "/api/notes/assets"], ["PUT", "/api/notes/abcdef123456"], ["POST", "/api/notes/abcdef123456/pin"], ["POST", "/api/notes/abcdef123456/items/a-b/task"]] as const) expect([m, p, isWriteRoute(m, p)]).toEqual([m, p, true]);
    for (const [m, p] of [["GET", "/api/notes"], ["DELETE", "/api/notes/abcdef123456"], ["POST", "/api/notes/abcdef123456/delete"], ["POST", "/api/notes/short/pin"]] as const) expect([m, p, isWriteRoute(m, p)]).toEqual([m, p, false]);
    expect(notesDbPath()).toContain("notes.db");
  });
});
