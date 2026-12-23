import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { makeNotesModule, type NotesHostCaller } from "../src/server/notes.api.ts";
import { maskNotes } from "../src/server/notes.privacy.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
afterEach(() => setPrivacy(false));
const PORT = 5759; // only in the Origin header: nothing listens
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const db = undefined as never;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]); // test-only
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD"; // test-only fake key

function setup() {
  const host = startNotes({ log: () => undefined, tasks: null, index: openNotesIndex({ path: join(process.env.CLAUDE_MANAGER_HOME!, "t.db") }), everyMs: 3_600_000 });
  const call: NotesHostCaller = async (req) => (host.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[req.verb]!(req.args, {}) as Promise<unknown>;
  return { mod: makeNotesModule(call), host };
}
type Mod = ReturnType<typeof setup>["mod"];
const get = (mod: Mod, path: string, headers: Record<string, string> = { "x-cm-token": TOKEN }) => mod.read(db, new URL(`${BASE}${path}`), new Request(`${BASE}${path}`, { headers }), RW)!;
const send = (mod: Mod, method: string, path: string, body: unknown, h: Record<string, string> = {}) =>
  mod.write(new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...h }, body: JSON.stringify(body) }), db, path, RW, PORT);

describe("notes in privacy mode", () => {
  test("list, read and the write answer carry no secret, and the file keeps it", async () => {
    const { mod, host } = setup();
    const made = (await (await send(mod, "POST", "/api/notes", { title: `key ${SECRET}`, body: `token: ${SECRET}\nhello` })).json()) as { note: { id: string; etag: string } };
    setPrivacy(true);
    const one = await (await get(mod, `/api/notes/${made.note.id}`)).text();
    expect(one).not.toContain(SECRET);
    expect(one).toContain("hello");
    expect(JSON.parse(one).note.etag).toBe(made.note.etag);
    expect(await (await get(mod, "/api/notes")).text()).not.toContain(SECRET);
    expect(await (await get(mod, `/api/notes?q=hello`)).text()).not.toContain(SECRET);
    expect(await (await get(mod, `/api/notes?q=token`)).text()).not.toContain(SECRET);
    expect(await (await get(mod, `/api/notes/${made.note.id}/history`)).text()).not.toContain(SECRET);
    expect(await (await send(mod, "POST", `/api/notes/${made.note.id}/summarise`, {})).text()).not.toContain(SECRET);
    setPrivacy(false);
    expect(await (await get(mod, `/api/notes/${made.note.id}`)).text()).toContain(SECRET);
    host.dispose();
  });

  test("a text edit is refused while it is on, and the real note is untouched; pinning still works", async () => {
    const { mod, host } = setup();
    const made = (await (await send(mod, "POST", "/api/notes", { title: "t", body: `k: ${SECRET}` })).json()) as { note: { id: string } };
    setPrivacy(true);
    for (const patch of [{ body: "[masked]" }, { title: "x" }, { tags: ["a"] }]) expect((await send(mod, "PUT", `/api/notes/${made.note.id}`, patch, { "if-match": "*" })).status).toBe(403);
    expect((await send(mod, "POST", `/api/notes/${made.note.id}/tags`, { tags: ["a"] })).status).toBe(403);
    expect((await send(mod, "POST", `/api/notes/${made.note.id}/pin`, { pinned: true })).status).toBe(200);
    setPrivacy(false);
    expect(await (await get(mod, `/api/notes/${made.note.id}`)).text()).toContain(SECRET);
    host.dispose();
  });

  test("tag facets are masked, spoken text is left out and none can be added", async () => {
    const { mod, host } = setup();
    const tag = "sk-ant-api03-abcdefghijklmnopqrstuvw"; // test-only fake key, short enough for a tag
    const { note } = (await (await send(mod, "POST", "/api/notes", { title: "t", tags: [tag] })).json()) as { note: { id: string } };
    expect((await send(mod, "POST", `/api/notes/${note.id}/voice`, { text: "what I said aloud" })).status).toBe(200);
    expect(await (await get(mod, "/api/notes")).text()).toContain(tag);
    const found = async () => (await (await get(mod, "/api/notes?q=aloud&spoken=true")).json()) as { total: number; items: unknown[]; facets: { kind: { voice: number } } };
    expect(await found()).toMatchObject({ total: 1, facets: { kind: { voice: 1 } }, items: [{ heard: { text: "what I said aloud" } }] });
    setPrivacy(true);
    expect(await found()).toMatchObject({ total: 0, facets: { kind: { voice: 0 } }, items: [] });
    expect(maskNotes({ items: [{ id: "a", heard: { in: "voice", n: 1, text: "aloud" } }] })).toEqual({ items: [{ id: "a" }] } as never);
    const page = (await (await get(mod, "/api/notes")).json()) as { facets: { tags: { tag: string; count: number }[] } };
    expect(page.facets.tags).toHaveLength(1);
    expect(page.facets.tags[0]!.count).toBe(1);
    expect(JSON.stringify(page)).not.toContain(tag);
    const one = await (await get(mod, `/api/notes/${note.id}`)).text();
    expect(one).not.toContain("what I said aloud");
    expect(JSON.parse(one).note).not.toHaveProperty("spoken");
    expect((await send(mod, "POST", `/api/notes/${note.id}/voice`, { text: "more" })).status).toBe(403);
    host.dispose();
  });

  test("a picture needs the dashboard's own page or the token, and is hidden in privacy mode", async () => {
    const { mod, host } = setup();
    const up = await mod.write(new Request(`${BASE}/api/notes/assets?project=_global`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "image/png" }, body: PNG as BodyInit }), db, "/api/notes/assets", RW, PORT);
    const url = ((await up.json()) as { url: string }).url;
    expect((await get(mod, url, {})).status).toBe(403); // a bare client
    expect((await get(mod, url, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(mod, url, { "sec-fetch-site": "same-origin" })).status).toBe(200); // an <img> on the dashboard
    expect((await get(mod, url, { "x-cm-token": "w".repeat(64) })).status).toBe(403);
    expect((await get(mod, url)).status).toBe(200);
    expect((await mod.read(db, new URL(`${BASE}${url}`), new Request(`${BASE}${url}`, { headers: { "sec-fetch-site": "same-origin" } }), { readOnly: true, token: null })!).status).toBe(403);
    setPrivacy(true);
    expect((await get(mod, url, { "sec-fetch-site": "same-origin" })).status).toBe(403);
    host.dispose();
  });
});
