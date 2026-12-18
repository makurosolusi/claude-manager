import { describe, expect, test } from "bun:test";
import { readGlobal, suggestGlobal } from "../src/brain/brain.global.store.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { globalBrainModule as mod } from "../src/server/brain.global.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const db = undefined as never; // the module never touches the database

const get = async (path: string) => (await mod.read(db, new URL(`${BASE}${path}`)))!;
const send = (path: string, body: unknown, session = RW) =>
  mod.write(new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), db, path, session, PORT);
const json = async (r: Response | Promise<Response>) => (await (await r).json()) as Record<string, any>;

describe("global brain API", () => {
  test("is routed before the project brain module and owns only its prefix", () => {
    const first = API_MODULES.find((m) => m.matches("/api/brain/_global"));
    expect(first?.isWrite("POST", "/api/brain/_global/items")).toBe(true);
    expect(mod.matches("/api/brain/proj-a")).toBe(false);
    expect(mod.isWrite("GET", "/api/brain/_global/items")).toBe(false);
  });

  test("add, edit, pin, remove as the owner; GET shows notes, etag and the project's budget", async () => {
    const added = await json(send("/api/brain/_global/items", { text: "Reply in plain English" }));
    expect(added.result).toMatchObject({ merged: false, item: { id: "g1", source: { by: "owner" } } });
    expect((await json(send("/api/brain/_global/items", { text: "reply in plain english" }))).result.merged).toBe(true);
    expect((await json(send("/api/brain/_global/items/g1", { action: "edit", text: "Reply in plain words" }))).result.text).toBe("Reply in plain words");
    expect((await json(send("/api/brain/_global/items/g1", { action: "pin" }))).result.pinned).toBe(true);
    const view = await json(get("/api/brain/_global?key=proj-a"));
    expect(view).toMatchObject({ items: [{ id: "g1", pinned: true }], candidates: [], etag: readGlobal().etag });
    expect(view.budget).toMatchObject({ global: { max: 1000, archived: 0 }, project: { used: 0, max: 1600 } });
    expect(view.budget.global.used).toBeGreaterThan(0);
    expect((await json(send("/api/brain/_global/items/g1", { action: "confirm" }))).result.approval).toMatchObject({ by: "owner", via: "dashboard" });
    expect((await json(send("/api/brain/_global/items/g1", { action: "remove" }))).result.id).toBe("g1");
    expect(readGlobal().brain.items).toEqual([]);
  });

  test("move to a project and back, Promote and Dismiss", async () => {
    await send("/api/brain/_global/items", { text: "Keep commits small" });
    const moved = await json(send("/api/brain/_global/move", { from: "global", id: "g1", key: "proj-a" }));
    expect(moved.result).toMatchObject({ scope: "project", id: "b1" });
    expect(readBrain("proj-a").sections.conventions[0]).toMatchObject({ text: "Keep commits small", src: "owner" });
    expect((await json(send("/api/brain/_global/move", { from: "project", id: "b1", key: "proj-a" }))).result.scope).toBe("global");
    await suggestGlobal("proj-a", ["Prefer plain words", "Ask before deleting"], "2026-11-30T00:00:00.000Z");
    const [a, b] = readGlobal().brain.candidates;
    const promoted = (await json(send(`/api/brain/_global/candidates/${a!.id}`, { action: "promote" }))).result.item;
    expect(promoted).toMatchObject({ text: "Prefer plain words", approval: { by: "owner", via: "dashboard" } });
    expect((await send(`/api/brain/_global/candidates/${b!.id}`, { action: "dismiss" })).status).toBe(200);
    expect(readGlobal().brain).toMatchObject({ candidates: [], items: [{ text: "Keep commits small" }, { text: "Prefer plain words" }] });
  });

  test("403 read-only, 400 bad input, 404 unknown note, 412 stale etag", async () => {
    expect((await send("/api/brain/_global/items", { text: "x" }, RO)).status).toBe(403);
    expect((await send("/api/brain/_global/items", { text: 3 })).status).toBe(400);
    expect((await send("/api/brain/_global/items", { text: "   " })).status).toBe(400);
    expect((await send("/api/brain/_global/items/g1", { action: "explode" })).status).toBe(400);
    expect((await send("/api/brain/_global/move", { from: "x", id: "g1", key: "proj-a" })).status).toBe(400);
    expect((await send("/api/brain/_global/move", { from: "global", id: "g1", key: "../etc" })).status).toBe(400);
    expect((await send("/api/brain/_global/candidates/g1", { action: "maybe" })).status).toBe(400);
    expect((await get("/api/brain/_global?key=bad_key")).status).toBe(400);
    expect((await send("/api/brain/_global/items/g9", { action: "remove" })).status).toBe(404);
    expect((await send("/api/brain/_global/items", { text: "Fresh note", etag: "stale" })).status).toBe(412);
    expect(readGlobal().brain.items).toEqual([]);
  });
});
