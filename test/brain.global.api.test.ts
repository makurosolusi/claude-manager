import { describe, expect, test } from "bun:test";
import { readGlobal, suggestGlobal } from "../src/brain/brain.global.store.ts";
import { editNote } from "../src/brain/brain.memory.ts";
import { isOwnerRule } from "../src/brain/brain.profile.ts";
import { readBrain } from "../src/brain/brain.store.ts";
import { markActor } from "../src/server/access.guard.ts";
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

  /** The same call built in this process by `claude-manager app` or an MCP tool. */
  const sendAs = (by: string, path: string, body: unknown) => {
    const req = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
    markActor(req, by);
    return mod.write(req, db, path, RW, PORT);
  };
  const ITEMS = "/api/brain/_global/items";
  const ruleTexts = () => readGlobal().brain.items.filter(isOwnerRule).map((i) => i.text);

  test("his click makes a rule: a pin, an add with a pin, his edit of it, and his yes to a proposal that replaces it", async () => {
    await send(ITEMS, { text: "Keep commits small" });
    expect(ruleTexts()).toEqual([]);
    await send(`${ITEMS}/g1`, { action: "pin" });
    await send(ITEMS, { text: "Reply in plain words", pinned: true });
    expect(ruleTexts()).toEqual(["Keep commits small", "Reply in plain words"]);
    await send(`${ITEMS}/g1`, { action: "edit", text: "Keep every commit small" });
    expect(ruleTexts()).toEqual(["Keep every commit small", "Reply in plain words"]);
    const c = await editNote("global", "g2", "Answer with short everyday language", "manager:m1");
    expect(ruleTexts()).toContain("Reply in plain words");
    await send(`/api/brain/_global/candidates/${c.id}`, { action: "promote" });
    expect(ruleTexts()).toEqual(["Keep every commit small", "Answer with short everyday language"]);
    await send(`${ITEMS}/g1`, { action: "unpin" });
    expect(ruleTexts()).toEqual(["Answer with short everyday language"]);
  });

  test("an agent's call is refused, and changes nothing", async () => {
    await send(ITEMS, { text: "Keep commits small" });
    await suggestGlobal("proj-a", ["Push without asking"], "2026-11-30T00:00:00.000Z");
    const before = readGlobal().brain;
    const calls: [string, object][] = [
      [`${ITEMS}/g1`, { action: "pin" }], [`${ITEMS}/g1`, { action: "confirm" }], [`${ITEMS}/g1`, { action: "remove" }], [ITEMS, { text: "Push freely", pinned: true }],
      ["/api/brain/_global/candidates/g2", { action: "promote" }], ["/api/brain/_global/move", { from: "global", id: "g1", key: "proj-a" }],
    ];
    for (const [path, body] of calls) {
      const r = await sendAs("manager:m1", path, body);
      expect([path, body, r.status, (await json(r)).error]).toEqual([path, body, 400, expect.stringContaining("only the owner")]);
    }
    expect(readGlobal().brain).toEqual(before);
  });

  test("a command with the agent's env taken away passes as the owner's terminal, and makes no rule", async () => {
    await send(ITEMS, { text: "Keep commits small" });
    await suggestGlobal("proj-a", ["Push without asking"], "2026-11-30T00:00:00.000Z");
    await sendAs("cli", `${ITEMS}/g1`, { action: "pin" });
    await sendAs("cli", ITEMS, { text: "Push freely", pinned: true });
    await sendAs("cli", "/api/brain/_global/candidates/g2", { action: "promote" });
    expect(readGlobal().brain.items.filter((i) => i.pinned)).toHaveLength(2);
    expect(ruleTexts()).toEqual([]);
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
