import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { blockCounts } from "../src/db/policy.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { newRequest } from "../src/policy/policy.request.ts";
import { writeRequests } from "../src/policy/policy.requests.store.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { SUGGEST_WINDOW_DAYS } from "../src/policy/policy.suggest.ts";
import type { HostCaller } from "../src/server/policy.requests.api.ts";
import { makePolicySuggestModule, OWNER_ID } from "../src/server/policy.suggest.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const NOW = new Date("2026-11-28T12:00:00.000Z"); // test-only
const HOUR = 3_600_000;
const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
let n = 0;

function addRows(db: Database, role: string, cap: string, decision: string, hoursAgo: number, times: number, rule = "balanced:x") {
  for (let i = 0; i < times; i++) {
    db.run("INSERT INTO policy_decisions (line_hash, ts, role, tool, cap, decision, rule) VALUES (?, ?, ?, 'Bash', ?, ?, ?)", [`h${n++}`, iso(hoursAgo), role, cap, decision, rule]);
  }
}

async function setup() {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setCell(applyPreset(c, "balanced", "user"), "coder", "shell", "ask"));
  const db = openDb();
  addRows(db, "coder", "shell", "deny", 2, 3, "escalated:balanced");
  addRows(db, "coder", "shell", "ask", 50, 2);
  addRows(db, "coder", "shell", "deny", 24 * 9, 9); // outside the window
  addRows(db, "main", "shell", "deny", 2, 4);
  return db;
}

type Sent = { verb: string; args: Record<string, unknown> };
function fakeHost(reply: () => unknown = () => ({ status: "filed", id: "r1" })) {
  const sent: Sent[] = [];
  const call: HostCaller = async (r) => {
    sent.push(r as Sent);
    const out = reply();
    if (out instanceof Error) throw out;
    return out;
  };
  return { sent, mod: makePolicySuggestModule(call, () => NOW) };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const file = (mod: Mod, db: Database, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}/api/policy/suggestions/file`, {
      method: "POST",
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers },
      body: JSON.stringify(body),
    }),
    db, "/api/policy/suggestions/file", over.session ?? RW, PORT,
  );
const list = async (mod: Mod, db: Database) => (await mod.read(db, new URL(`${BASE}/api/policy/suggestions`)))!;
const body = { row: "coder", cap: "shell", decision: "allow" };

describe("blockCounts", () => {
  test("groups deny, escalated deny and ask per role and cap inside the window; recent is counted separately", async () => {
    const db = await setup();
    const rows = blockCounts(db, iso(24 * 7), iso(24));
    const coder = rows.find((r) => r.role === "coder" && r.cap === "shell")!;
    expect(coder).toMatchObject({ denied: 0, escalated: 3, asked: 2, recent: 3, lastAt: iso(2) });
    expect(blockCounts(db, iso(1))).toEqual([]);
  });
});

describe("GET /api/policy/suggestions", () => {
  test("returns the ranked items, read-only included; main is left out", async () => {
    const db = await setup();
    const res = await list(fakeHost().mod, db);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(items).toEqual([{
      row: "coder", cap: "shell", from: "ask", to: "allow", blocked: 3, asked: 2, lastAt: iso(2), risk: "high", reason: "Suggested from 5 blocks in 7 days",
    }]);
  });
  test("a pending request for the cell hides it", async () => {
    const db = await setup();
    writeRequests([newRequest({ changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }], reason: "x" }, NOW)]);
    expect(await (await list(fakeHost().mod, db)).json()).toEqual({ items: [] });
  });
  test("routing: only POST /file is a write route", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("POST", "/api/policy/suggestions/file")).toBe(true);
    expect(mod.isWrite("GET", "/api/policy/suggestions")).toBe(false);
    expect(mod.matches("/api/policy/suggestions")).toBe(true);
    expect(mod.matches("/api/policy/requests")).toBe(false);
  });
});

describe("POST /api/policy/suggestions/file", () => {
  test("files through the host as the owner with the block count in the reason", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    const res = await file(mod, db, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "filed", id: "r1" });
    expect(sent).toEqual([{
      verb: "policy.request",
      args: { managerId: OWNER_ID, changes: [{ row: "coder", capability: "shell", decision: "allow" }], reason: "Suggested from 5 blocks in 7 days" },
    }]);
  });
  test("host down → 503 with the start-host action; host 4xx passes through", async () => {
    const db = await setup();
    const down = await file(fakeHost(() => new HostDownError("claude-manager host is not running")).mod, db, body);
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ action: "start-host" });
    const refused = await file(fakeHost(() => new HostCallError("coder.shell → allow was refused", 400)).mod, db, body);
    expect(refused.status).toBe(400);
  });
  test("write guards: read-only 403, no token 403, foreign origin 403, wrong type 415; the host is never called", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    expect((await file(mod, db, body, { session: RO })).status).toBe(403);
    expect((await file(mod, db, body, { headers: { "x-cm-token": "" } })).status).toBe(403);
    expect((await file(mod, db, body, { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await file(mod, db, body, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect(sent).toEqual([]);
  });
  test("bad bodies are 400; a cell with no recent blocks is 409; neither reaches the host", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    for (const b of [null, [], { cap: "shell", decision: "allow" }, { row: "coder", cap: "nope", decision: "allow" }, { row: "coder", cap: "shell", decision: "maybe" }]) {
      expect((await file(mod, db, b)).status).toBe(400);
    }
    expect((await file(mod, db, { row: "coder", cap: "web", decision: "ask" })).status).toBe(409);
    expect(sent).toEqual([]);
  });
  test("only the suggested next step is accepted: a jump or a no-op is 400, and the 409 text uses the window constant", async () => {
    const db = await setup();
    const { sent, mod } = fakeHost();
    for (const decision of ["deny", "ask", "default"]) expect((await file(mod, db, { ...body, decision })).status).toBe(400); // coder.shell is ask → allow
    expect(sent).toEqual([]);
    const none = await file(mod, db, { row: "coder", cap: "web", decision: "ask" });
    expect(((await none.json()) as { error: string }).error).toContain(`last ${SUGGEST_WINDOW_DAYS} days`);
  });
});
