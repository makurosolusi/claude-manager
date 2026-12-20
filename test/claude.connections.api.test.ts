import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { claudeDir } from "../src/app.paths.ts";
import { resetTestGate } from "../src/claude/connection.check.ts";
import { connectionPath, readList, writeList } from "../src/claude/connection.store.ts";
import { historyPath } from "../src/claude/connections.history.ts";
import { getCurrent } from "../src/claude/connections.state.ts";
import type { ConnectionsView } from "../src/claude/connections.types.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeClaudeConnectionModule } from "../src/server/claude.connection.api.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
beforeEach(resetTestGate);
const SECRET = "sk-test-secret-token-abcd"; // test-only
const SECRET2 = "sk-test-second-token-wxyz"; // test-only
const URL_OK = "https://proxy.example.test"; // test-only
const PORT = 5791;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());
const seen: string[] = []; // every response body, to prove no token ever leaves
const call = async (path: string, init?: RequestInit, session: WriteSession = RW) => {
  const res = (await handleRequest(new Request(`${BASE}${path}`, init), db, PORT, undefined, session))!;
  seen.push(await res.clone().text());
  return res;
};
const send = (method: string, path: string, body: unknown, etag?: string, session?: WriteSession) =>
  call(path, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) }, body: JSON.stringify(body) }, session);
const put = (body: unknown, etag?: string, session?: WriteSession) => send("PUT", "/api/claude/connections", body, etag, session);
const get = async (path = "/api/claude/connections") => (await (await call(path)).json()) as ConnectionsView;
const two = { mode: "auto", entries: [{ name: "A", kind: "token", baseUrl: URL_OK, token: SECRET }, { name: "B", kind: "token", baseUrl: URL_OK, token: SECRET2 }] };

describe("connections api", () => {
  afterEach(() => {
    for (const body of seen.splice(0)) for (const s of [SECRET, SECRET2]) expect(body).not.toContain(s);
  });

  test("the UI reads and writes exactly the list file: PUT lands on disk, an edit on disk shows in GET", async () => {
    const v = (await (await put(two, "none")).json()) as ConnectionsView;
    expect(v.entries.map((e) => e.name)).toEqual(["A", "B"]);
    expect(readList().entries.map((e) => [e.name, e.token])).toEqual([["A", SECRET], ["B", SECRET2]]);
    const { list, etag } = { list: readList(), etag: v.etag };
    writeList({ ...list, entries: [...list.entries].reverse() }, etag);
    const after = await get();
    expect(after.entries.map((e) => e.name)).toEqual(["B", "A"]);
    expect(after.etag).not.toBe(v.etag);
    expect(after.usedByKnown).toBe(false); // no host running in this test
    expect(after.entries[0]).toMatchObject({ fingerprint: expect.stringMatching(/^…wxyz·[0-9a-f]{8}$/), quota: "unknown", connected: null, usedBy: { managers: [], workers: [] } });
  });

  test("PUT: token undefined keeps it, a string replaces it; reorder keeps ids; If-Match guards", async () => {
    const v = (await (await put(two, "none")).json()) as ConnectionsView;
    const [a, b] = v.entries;
    expect((await put({ mode: "auto", entries: [] })).status).toBe(428);
    expect((await put({ mode: "auto", entries: [] }, "stale")).status).toBe(412);
    const body = { mode: "manual", preferred: a!.id, entries: [{ id: b!.id, name: "B", kind: "token", baseUrl: URL_OK }, { id: a!.id, name: "A2", kind: "token", baseUrl: URL_OK, token: "sk-replaced-token-1234" }] };
    const r = (await (await put(body, v.etag)).json()) as ConnectionsView;
    expect(r).toMatchObject({ mode: "manual", preferred: a!.id, active: a!.id });
    expect(readList().entries.map((e) => [e.id, e.token])).toEqual([[b!.id, SECRET2], [a!.id, "sk-replaced-token-1234"]]);
    expect((await put({ mode: "auto", entries: [{ id: b!.id, name: "B", kind: "token", baseUrl: "https://other.example.test" }] }, r.etag)).status).toBe(400);
    expect((await put({ mode: "auto", entries: [{ name: "X", kind: "token", baseUrl: URL_OK }] }, r.etag)).status).toBe(400);
  });

  test("an agent caller is refused on every write and on backups/history; a read-only session too", async () => {
    await put(two, "none");
    for (const [method, path] of [["PUT", "/api/claude/connections"], ["POST", "/api/claude/connections/restore"], ["POST", "/api/claude/connections/use"], ["POST", "/api/claude/connections/import-env"], ["POST", "/api/claude/connections/test"], ["POST", "/api/claude/connections/detect"]] as const) {
      const req = new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": "x" }, body: "{}" });
      markActor(req, "manager:m1");
      const res = await makeClaudeConnectionModule().write(req, db, path, RW, PORT);
      expect([path, res.status]).toEqual([path, 403]);
    }
    const r = new Request(`${BASE}/api/claude/connections/backups`);
    markActor(r, "manager:m1");
    expect(((await makeClaudeConnectionModule().read(db, new URL(r.url), r)) as Response).status).toBe(403);
    expect((await put(two, "none", { readOnly: true, token: null })).status).toBe(403);
  });

  test("backups list and restore round-trip", async () => {
    const v1 = (await (await put(two, "none")).json()) as ConnectionsView;
    const v2 = (await (await put({ mode: "auto", entries: [] }, v1.etag)).json()) as ConnectionsView;
    const backups = (await (await call("/api/claude/connections/backups")).json()) as { id: string; names: string[] }[];
    expect(backups[0]!.names).toEqual(["A", "B"]);
    expect((await send("POST", "/api/claude/connections/restore", { id: backups[0]!.id }, "stale")).status).toBe(412);
    const r = (await (await send("POST", "/api/claude/connections/restore", { id: backups[0]!.id }, v2.etag)).json()) as ConnectionsView;
    expect(r.entries.map((e) => e.name)).toEqual(["A", "B"]);
    expect(readList().source).toBe("restore");
  });

  test("use makes the connection current and writes an owner-pick history line", async () => {
    const v = (await (await put(two, "none")).json()) as ConnectionsView;
    const r = (await (await send("POST", "/api/claude/connections/use", { id: v.entries[1]!.id }, v.etag)).json()) as ConnectionsView;
    expect([getCurrent(), r.active]).toEqual([v.entries[1]!.id, v.entries[1]!.id]);
    const h = (await (await call("/api/claude/connections/history?limit=5")).json()) as { events: { kind: string; to: { name: string } }[] };
    expect(h.events[0]).toMatchObject({ kind: "owner-pick", to: { name: "B" } });
    expect(readFileSync(historyPath(), "utf8")).not.toContain(SECRET2);
  });

  test("import-env moves a settings token into the list and removes only the moved names", async () => {
    mkdirSync(claudeDir(), { recursive: true });
    const settings = `${claudeDir()}/settings.json`;
    writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: URL_OK, ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_API_KEY: "k-keep", FOO: "1" } }));
    expect((await get()).settingsEnv).toEqual([{ scope: "user", path: settings, names: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"] }]);
    const r = await send("POST", "/api/claude/connections/import-env", { scope: "user" }, "none");
    expect(r.status).toBe(200);
    expect(readList().entries).toEqual([expect.objectContaining({ kind: "token", baseUrl: URL_OK, token: SECRET })]);
    expect(JSON.parse(readFileSync(settings, "utf8")).env).toEqual({ ANTHROPIC_API_KEY: "k-keep", FOO: "1" });
    expect(readFileSync(connectionPath(), "utf8")).toContain(SECRET); // stored, just never served
  });

  test("test answers fp, latency and error class, never the token; 429 inside the cooldown", async () => {
    const v = (await (await put(two, "none")).json()) as ConnectionsView;
    const mod = makeClaudeConnectionModule({ run: async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: `401 bad ${SECRET}` }), stderr: "" }) });
    const req = () => new Request(`${BASE}/api/claude/connections/test`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": v.etag }, body: JSON.stringify({ id: v.entries[0]!.id }) });
    const res = await mod.write(req(), db, "/api/claude/connections/test", RW, PORT);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, errorClass: "auth", fp: v.entries[0]!.fingerprint });
    expect(text).not.toContain(SECRET);
    expect((await mod.write(req(), db, "/api/claude/connections/test", RW, PORT)).status).toBe(429);
  });

  test("detect: an OpenAI-type server gives openai with suggestions; a saved token is used without being echoed; a changed host is refused", async () => {
    const seenAuth: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        seenAuth.push(req.headers.get("authorization") ?? "");
        if (new URL(req.url).pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "gpt-6.2-sol" }, { id: "gpt-5.5" }, { id: "gpt-5.4-mini" }] });
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const local = `http://127.0.0.1:${server.port}`;
      const typed = await send("POST", "/api/claude/connections/detect", { baseUrl: local, token: SECRET });
      expect(typed.status).toBe(200);
      const r = (await typed.json()) as { api: string; baseUrl: string; suggested: Record<string, string> };
      expect(r).toMatchObject({ api: "openai", baseUrl: `${local}/v1` });
      expect(r.suggested.haiku).toBe("gpt-5.4-mini");
      expect(seenAuth.some((a) => a.includes(SECRET))).toBe(true);

      const v = (await (await put({ mode: "auto", entries: [{ name: "L", kind: "token", baseUrl: local, token: SECRET2 }] }, "none")).json()) as ConnectionsView;
      const saved = await send("POST", "/api/claude/connections/detect", { baseUrl: local, id: v.entries[0]!.id });
      expect(await saved.json()).toMatchObject({ api: "openai" });
      expect(seenAuth.some((a) => a.includes(SECRET2))).toBe(true);

      const moved = await send("POST", "/api/claude/connections/detect", { baseUrl: URL_OK, id: v.entries[0]!.id });
      expect(moved.status).toBe(400);
      expect(await moved.text()).toContain("host changed");
      expect((await send("POST", "/api/claude/connections/detect", { baseUrl: local })).status).toBe(400);
    } finally {
      await server.stop(true);
    }
  });

  test("detect: an Anthropic-type server gives anthropic with its model ids as options and no suggested map", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/v1/messages") return Response.json({ type: "error", error: { type: "invalid_request_error", message: "x" } }, { status: 400 });
        if (path === "/v1/models") return Response.json({ data: [{ type: "model", id: "kimi-k2" }], has_more: false });
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const r = await send("POST", "/api/claude/connections/detect", { baseUrl: `http://127.0.0.1:${server.port}`, token: SECRET });
      expect(r.status).toBe(200);
      const text = await r.text();
      expect(JSON.parse(text)).toMatchObject({ api: "anthropic", models: ["kimi-k2"], suggested: {} });
      expect(text).not.toContain(SECRET);
    } finally {
      await server.stop(true);
    }
  });
});
