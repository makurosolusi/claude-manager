import { describe, expect, test } from "bun:test";
import { appendHistory, readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { type BrainHostCaller, makeBrainModule } from "../src/server/brain.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const MANAGER = "11111111-2222-4333-8444-555555555555"; // test-only manager id
const db = undefined as never; // the module never touches the database

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(reply: (req: Sent) => unknown = () => ({ ok: true })) {
  const sent: Sent[] = [];
  const call: BrainHostCaller = async (req) => {
    sent.push(req as Sent);
    const out = reply(req as Sent);
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, mod: makeBrainModule(call) };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const get = async (mod: Mod, path: string) => (await mod.read(db, new URL(`${BASE}${path}`)))!;
const send = (mod: Mod, method: string, path: string, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers }, body: JSON.stringify(body) }),
    db, path, over.session ?? RW, PORT,
  );

function seed(key = "proj-a") {
  writeBrain(key, emptyBrain(), readBrain(key).etag);
  appendHistory(key, { ts: "2026-11-28T00:00:00.000Z", source: "owner", ops: [], inverse: [] });
  appendHistory(key, { ts: "2026-11-28T00:00:01.000Z", source: "owner", ops: [], inverse: [] });
  return key;
}

describe("brain reads (files only)", () => {
  test("list, view and history work with the host down", async () => {
    const key = seed();
    const { sent, mod } = fakeHost(() => new HostDownError("host is not running"));
    const list = (await (await get(mod, "/api/brain")).json()) as { items: Array<{ key: string }> };
    expect(list.items.map((r) => r.key)).toEqual([key]);
    const view = await get(mod, `/api/brain/${key}`);
    expect(view.status).toBe(200);
    expect(((await view.json()) as { key: string }).key).toBe(key);
    const hist = (await (await get(mod, `/api/brain/${key}/history`)).json()) as { items: Array<{ ts: string }> };
    expect(hist.items.map((l) => l.ts)).toEqual(["2026-11-28T00:00:01.000Z", "2026-11-28T00:00:00.000Z"]);
    expect(sent).toEqual([]);
  });
  test("history limit is honoured and bounded 1-200", async () => {
    const key = seed();
    const { mod } = fakeHost();
    const one = (await (await get(mod, `/api/brain/${key}/history?limit=1`)).json()) as { items: unknown[] };
    expect(one.items).toHaveLength(1);
    for (const bad of ["0", "201", "x", "1.5"]) expect((await get(mod, `/api/brain/${key}/history?limit=${bad}`)).status).toBe(400);
  });
  test("an invalid key is 404", async () => {
    const { mod } = fakeHost();
    for (const path of ["/api/brain/bad_key", "/api/brain/..%2Fx", "/api/brain/bad.key/history"]) {
      expect((await get(mod, path)).status).toBe(404);
    }
  });
  test("a valid key with no brain yet is an empty view whose etag creates it", async () => {
    const { mod } = fakeHost();
    const res = await get(mod, "/api/brain/nothing-here");
    expect(res.status).toBe(200);
    const view = (await res.json()) as { key: string; etag: string; updatedAt: string | null; sections: Record<string, unknown[]> };
    expect(view).toMatchObject({ key: "nothing-here", updatedAt: null });
    expect(Object.values(view.sections).flat()).toEqual([]);
    expect(writeBrain("nothing-here", emptyBrain(), view.etag).updatedAt).not.toBeNull();
  });
});

describe("brain writes (guard, then host)", () => {
  test("PUT, pin, unpin, undo and checkpoint reach their host verbs", async () => {
    const { sent, mod } = fakeHost();
    expect((await send(mod, "PUT", "/api/brain/proj-a", { sections: { goals: [] }, etag: "abc" })).status).toBe(200);
    expect((await send(mod, "POST", "/api/brain/proj-a/items/i7", { action: "pin" })).status).toBe(200);
    expect((await send(mod, "POST", "/api/brain/proj-a/items/i7", { action: "unpin" })).status).toBe(200);
    expect((await send(mod, "POST", "/api/brain/proj-a/undo", { ts: "2026-11-28T00:00:01.000Z" })).status).toBe(200);
    expect((await send(mod, "POST", `/api/managers/${MANAGER}/checkpoint`, {})).status).toBe(200);
    expect(sent).toEqual([
      { verb: "brain.put", args: { key: "proj-a", sections: { goals: [] }, etag: "abc" } },
      { verb: "brain.item", args: { key: "proj-a", id: "i7", action: "pin" } },
      { verb: "brain.item", args: { key: "proj-a", id: "i7", action: "unpin" } },
      { verb: "brain.item", args: { key: "proj-a", action: "undo", ts: "2026-11-28T00:00:01.000Z" } },
      { verb: "checkpoint", args: { managerId: MANAGER } },
    ]);
  });
  test("the reply of the host is returned as is", async () => {
    const { mod } = fakeHost(() => ({ queued: true }));
    expect(await (await send(mod, "POST", `/api/managers/${MANAGER}/checkpoint`, {})).json()).toEqual({ queued: true });
  });
  test("write guards: read-only 403, no token 403, foreign origin 403, wrong type 415", async () => {
    const { sent, mod } = fakeHost();
    const body = { sections: {}, etag: "abc" };
    expect((await send(mod, "PUT", "/api/brain/proj-a", body, { session: RO })).status).toBe(403);
    expect((await send(mod, "PUT", "/api/brain/proj-a", body, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await send(mod, "PUT", "/api/brain/proj-a", body, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await send(mod, "PUT", "/api/brain/proj-a", body, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await send(mod, "POST", `/api/managers/${MANAGER}/checkpoint`, {}, { session: RO })).status).toBe(403);
    expect(sent).toEqual([]);
  });
  test("host 412 and 400 pass through with their message", async () => {
    const stale = fakeHost(() => new HostCallError("brain proj-a changed since it was read", 412));
    const res = await send(stale.mod, "PUT", "/api/brain/proj-a", { sections: {}, etag: "old" });
    expect(res.status).toBe(412);
    expect(await res.json()).toEqual({ error: "brain proj-a changed since it was read" });
    const invalid = fakeHost(() => new HostCallError("brain is over its limits", 400));
    expect((await send(invalid.mod, "PUT", "/api/brain/proj-a", { sections: {}, etag: "x" })).status).toBe(400);
    const missing = fakeHost(() => new HostCallError("no such manager", 404));
    expect((await send(missing.mod, "POST", `/api/managers/${MANAGER}/checkpoint`, {})).status).toBe(404);
  });
  test("host down is 503 with the start-host action", async () => {
    const { mod } = fakeHost(() => new HostDownError("claude-manager host is not running"));
    const res = await send(mod, "POST", "/api/brain/proj-a/undo", { ts: "t" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ action: "start-host" });
  });
  test("bad bodies are 400 and never reach the host", async () => {
    const { sent, mod } = fakeHost();
    expect((await send(mod, "PUT", "/api/brain/proj-a", { sections: [], etag: "a" })).status).toBe(400);
    expect((await send(mod, "PUT", "/api/brain/proj-a", { sections: {} })).status).toBe(400);
    expect((await send(mod, "POST", "/api/brain/proj-a/items/i1", { action: "undo" })).status).toBe(400);
    expect((await send(mod, "POST", "/api/brain/proj-a/undo", {})).status).toBe(400);
    expect(sent).toEqual([]);
  });
});

describe("routing", () => {
  const { mod } = fakeHost();
  test("write routes by method and path", () => {
    expect(mod.isWrite("PUT", "/api/brain/proj-a")).toBe(true);
    expect(mod.isWrite("POST", "/api/brain/proj-a")).toBe(false);
    expect(mod.isWrite("POST", "/api/brain/proj-a/items/i1")).toBe(true);
    expect(mod.isWrite("POST", "/api/brain/proj-a/undo")).toBe(true);
    expect(mod.isWrite("GET", "/api/brain/proj-a/undo")).toBe(false);
    expect(mod.isWrite("DELETE", "/api/brain/proj-a")).toBe(false);
    expect(mod.isWrite("POST", `/api/managers/${MANAGER}/checkpoint`)).toBe(true);
    expect(mod.isWrite("POST", "/api/managers/not-an-id/checkpoint")).toBe(false);
  });
  test("/api/managers/:id/checkpoint is found by the brain module, not the managers module", () => {
    const first = API_MODULES.find((m) => m.matches(`/api/managers/${MANAGER}/checkpoint`))!;
    expect(first.isWrite("POST", `/api/managers/${MANAGER}/checkpoint`)).toBe(true);
    expect(first.isWrite("POST", `/api/managers/${MANAGER}/stop`)).toBe(false);
    expect(API_MODULES.find((m) => m.matches(`/api/managers/${MANAGER}/stop`))).not.toBe(first);
    expect(API_MODULES.find((m) => m.matches("/api/brain/proj-a"))).toBe(first);
  });
});
