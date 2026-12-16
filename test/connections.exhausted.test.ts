import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetTestGate } from "../src/claude/connection.check.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { readList } from "../src/claude/connection.store.ts";
import { getCurrent, markFailure } from "../src/claude/connections.state.ts";
import type { ConnectionsView } from "../src/claude/connections.types.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeClaudeConnectionModule } from "../src/server/claude.connection.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { dedupeInputs } from "../src/web/lib/claude.connection.ts";
import { useTempHome } from "./test.home.ts";

// The owner's 2026-12-14 report: Test said Connected, yet the only connection stayed "Exhausted until 08:55 PM", Switch
// now changed nothing, and a second row with the same token worked at once. A fake `claude -p` answers each real call.

useTempHome();
beforeEach(resetTestGate);
const SECRET = "sk-test-default-token-9876"; // test-only
const SECRET2 = "sk-test-second-token-wxyz"; // test-only
const URL_OK = "https://proxy.example.test"; // test-only
const BASE = "http://127.0.0.1:5793";
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RESET = new Date(Date.now() + 10 * 3_600_000).toISOString();
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());

let answer: "ok" | "limit" = "ok";
const calls: string[] = [];
const fakeClaude: OneshotRun = async (_argv, o) => {
  calls.push(o.env?.ANTHROPIC_AUTH_TOKEN === SECRET ? "default" : "other");
  return answer === "ok" ? { code: 0, stdout: JSON.stringify({ is_error: false, result: "pong" }), stderr: "" } : { code: 1, stdout: JSON.stringify({ is_error: true, result: "429 usage limit reached" }), stderr: "" };
};
const mod = makeClaudeConnectionModule({ run: fakeClaude });
const seen: string[] = [];
const call = async (method: string, path: string, body?: unknown, etag?: string) => {
  const req = new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const res = method === "GET" ? ((await mod.read(db, new URL(req.url), req)) as Response) : await mod.write(req, db, path, RW, 5793);
  seen.push(await res.clone().text());
  return res;
};
const get = async () => (await (await call("GET", "/api/claude/connections")).json()) as ConnectionsView;
const put = async (entries: unknown[], etag = "none") => (await (await call("PUT", "/api/claude/connections", { mode: "auto", entries }, etag)).json()) as ConnectionsView;
const entry = (name: string, token: string) => ({ name, kind: "token", baseUrl: URL_OK, token });
const exhaust = (id: string) => markFailure(readList().entries.find((e) => e.id === id)!, { kind: "rate_limit", resetsAt: RESET });

describe("an exhausted mark against real evidence", () => {
  afterEach(() => {
    for (const body of seen.splice(0)) for (const s of [SECRET, SECRET2]) expect(body).not.toContain(s);
    calls.splice(0);
    answer = "ok";
  });

  test("an exhausted mark, then a successful Test, clears it at once", async () => {
    const v = await put([entry("Default", SECRET)]);
    const id = v.entries[0]!.id;
    exhaust(id);
    expect(await get()).toMatchObject({ active: null, allUnusable: true, entries: [{ health: { status: "exhausted", until: RESET } }] });
    const r = await call("POST", "/api/claude/connections/test", { id }, v.etag);
    expect(await r.json()).toMatchObject({ ok: true, errorClass: null });
    const after = await get();
    expect(after).toMatchObject({ active: id, allUnusable: false });
    expect(after.entries[0]).toMatchObject({ health: { status: "ok", until: null }, connected: true, lastOk: expect.any(String), lastError: null });
    expect(calls).toEqual(["default"]);
  });

  test("a failed Test keeps the mark and shows the failure as the last real call", async () => {
    const v = await put([entry("Default", SECRET)]);
    exhaust(v.entries[0]!.id);
    answer = "limit";
    expect(await (await call("POST", "/api/claude/connections/test", { id: v.entries[0]!.id }, v.etag)).json()).toMatchObject({ ok: false, errorClass: "rate_limit" });
    expect((await get()).entries[0]).toMatchObject({ health: { status: "exhausted" }, connected: false, lastError: { class: "rate_limit" } });
  });

  test("Switch now to an exhausted entry runs a real call first: ok clears and switches, still limited is a 409", async () => {
    const v = await put([entry("A", SECRET2), entry("Default", SECRET)]);
    const id = v.entries[1]!.id;
    exhaust(id);
    answer = "limit";
    const refused = await call("POST", "/api/claude/connections/use", { id }, v.etag);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("Default is still unusable");
    expect(getCurrent()).not.toBe(id);
    resetTestGate();
    answer = "ok";
    const r = (await (await call("POST", "/api/claude/connections/use", { id }, v.etag)).json()) as ConnectionsView;
    expect([getCurrent(), r.active]).toEqual([id, id]);
    expect(r.entries[1]!.health.status).toBe("ok");
    expect(calls).toEqual(["default", "default"]);
  });

  test("a healthy entry switches without a real call", async () => {
    const v = await put([entry("A", SECRET2), entry("Default", SECRET)]);
    expect((await call("POST", "/api/claude/connections/use", { id: v.entries[1]!.id }, v.etag)).status).toBe(200);
    expect(calls).toEqual([]);
  });
});

describe("duplicate connections", () => {
  afterEach(() => {
    for (const body of seen.splice(0)) for (const s of [SECRET, SECRET2]) expect(body).not.toContain(s);
  });

  test("the same token is detected by hash; Merge keeps the original row and drops the duplicate", async () => {
    const v = await put([entry("Default", SECRET), entry("Other", SECRET2), entry("dua", SECRET)]);
    expect(v.entries.map((e) => e.duplicateOf)).toEqual([null, null, { id: v.entries[0]!.id, name: "Default" }]);
    const m = dedupeInputs(v, v.entries[2]!.id, "merge");
    expect([m.kept, m.gone]).toEqual([v.entries[0]!.id, v.entries[2]!.id]); // no real call on either: the original stays
    const merged = await put(m.entries, v.etag);
    expect(merged.entries.map((e) => [e.id, e.name, e.duplicateOf])).toEqual([[v.entries[0]!.id, "Default", null], [v.entries[1]!.id, "Other", null]]);
    expect(readList().entries.map((e) => e.token)).toEqual([SECRET, SECRET2]);
  });

  test("the owner's case: Merge of an ok duplicate into an exhausted Default ends with one usable row named Default", async () => {
    const v0 = await put([entry("Default", SECRET), entry("dua", SECRET)]);
    const [def, dua] = v0.entries;
    exhaust(def!.id);
    answer = "ok";
    expect(await (await call("POST", "/api/claude/connections/test", { id: dua!.id }, v0.etag)).json()).toMatchObject({ ok: true });
    const v = await get();
    // the same token went through on dua, so Default's mark is gone too; only dua has a call on record
    expect(v.entries.map((e) => [e.name, e.health.status, e.connected])).toEqual([["Default", "ok", null], ["dua", "ok", true]]);
    const m = dedupeInputs(v, dua!.id, "merge");
    expect([m.kept, m.gone]).toEqual([dua!.id, def!.id]);
    const merged = await put(m.entries, v.etag);
    expect(merged).toMatchObject({ active: dua!.id, allUnusable: false });
    expect(merged.entries.map((e) => [e.name, e.health.status, e.connected, e.duplicateOf])).toEqual([["Default", "ok", true, null]]);
  });

  test("Replace puts the duplicate in the original's place", async () => {
    const v = await put([entry("Default", SECRET), entry("Other", SECRET2), entry("dua", SECRET)]);
    const replaced = await put(dedupeInputs(v, v.entries[2]!.id, "replace").entries, v.etag);
    expect(replaced.entries.map((e) => [e.id, e.name])).toEqual([[v.entries[2]!.id, "dua"], [v.entries[1]!.id, "Other"]]);
    expect(readList().entries[0]!.token).toBe(SECRET);
  });
});
