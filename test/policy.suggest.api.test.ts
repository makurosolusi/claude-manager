import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { blockCounts } from "../src/db/policy.repository.ts";
import { openDb } from "../src/db/db.schema.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { newRequest } from "../src/policy/policy.request.ts";
import { writeRequests } from "../src/policy/policy.requests.store.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { makePolicySuggestModule } from "../src/server/policy.suggest.api.ts";
import { readDismissed } from "../src/server/policy.suggest.dismiss.ts";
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

const suggestMod = () => makePolicySuggestModule(() => NOW);
type Mod = ReturnType<typeof suggestMod>;

const list = async (mod: Mod, db: Database) => (await mod.read(db, new URL(`${BASE}/api/policy/suggestions`)))!;

describe("blockCounts", () => {
  test("groups deny (a legacy escalated deny included) and ask per role and cap inside the window; recent is counted separately", async () => {
    const db = await setup();
    const rows = blockCounts(db, iso(24 * 7), iso(24));
    const coder = rows.find((r) => r.role === "coder" && r.cap === "shell")!;
    expect(coder).toEqual({ role: "coder", cap: "shell", denied: 3, asked: 2, recent: 3, lastAt: iso(2) });
    expect(blockCounts(db, iso(1))).toEqual([]);
  });
});

describe("GET /api/policy/suggestions", () => {
  test("returns the ranked items, read-only included; main is left out", async () => {
    const db = await setup();
    const res = await list(suggestMod(), db);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(items).toEqual([{
      row: "coder", cap: "shell", from: "ask", to: "allow", blocked: 3, asked: 2, lastAt: iso(2), risk: "high", reason: "Suggested from 5 blocks in 7 days",
    }]);
  });
  test("a pending request for the cell hides it", async () => {
    const db = await setup();
    writeRequests([newRequest({ changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }], reason: "x" }, NOW)]);
    expect(await (await list(suggestMod(), db)).json()).toEqual({ items: [] });
  });
  test("routing: only POST /dismiss is a write route; the removed /file endpoint is not served", () => {
    const mod = suggestMod();
    expect(mod.isWrite("POST", "/api/policy/suggestions/dismiss")).toBe(true);
    expect(mod.isWrite("POST", "/api/policy/suggestions/file")).toBe(false);
    expect(mod.matches("/api/policy/suggestions/file")).toBe(false);
    expect(mod.isWrite("GET", "/api/policy/suggestions")).toBe(false);
    expect(mod.matches("/api/policy/suggestions")).toBe(true);
    expect(mod.matches("/api/policy/requests")).toBe(false);
  });
});

describe("POST /api/policy/suggestions/dismiss", () => {
  const dismiss = (mod: Mod, db: Database, b: unknown, session: WriteSession = RW) =>
    mod.write(
      new Request(`${BASE}/api/policy/suggestions/dismiss`, {
        method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(b),
      }),
      db, "/api/policy/suggestions/dismiss", session, PORT,
    );

  test("hides the cell from the list for a week; dismissed: false brings it back", async () => {
    const db = await setup();
    const mod = suggestMod();
    expect(mod.isWrite("POST", "/api/policy/suggestions/dismiss")).toBe(true);
    const res = await dismiss(mod, db, { row: "coder", cap: "shell" });
    expect([res.status, await res.json()]).toEqual([200, { dismissed: true }]);
    expect(await (await list(mod, db)).json()).toEqual({ items: [] });
    expect(Object.keys(readDismissed(new Date(NOW.getTime() + 6 * 24 * HOUR)))).toEqual(["coder.shell"]);
    expect(readDismissed(new Date(NOW.getTime() + 8 * 24 * HOUR))).toEqual({}); // a week later it is back
    await dismiss(mod, db, { row: "coder", cap: "shell", dismissed: false });
    expect(((await (await list(mod, db)).json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  test("a dismissal refills the list: the sixth cell moves up into the top 5", async () => {
    const db = await setup();
    const caps = ["web", "git", "test", "mcp", "edit"];
    // coder.shell (ask) leads; five more coder ask cells, fewer blocks each, so the last one starts out of the top 5.
    await applyPolicy((c) => caps.reduce((cfg, cap) => setCell(cfg, "coder", cap, "ask"), c));
    caps.forEach((cap, i) => addRows(db, "coder", cap, "deny", 30, caps.length - i)); // older than a day: no recent bonus
    const mod = suggestMod();
    const cells = async () => ((await (await list(mod, db)).json()) as { items: { cap: string }[] }).items.map((i) => i.cap);
    expect(await cells()).toEqual(["shell", "web", "git", "test", "mcp"]);
    await dismiss(mod, db, { row: "coder", cap: "shell" });
    expect(await cells()).toEqual(["web", "git", "test", "mcp", "edit"]);
  });

  test("bad bodies are 400 and read-only is 403", async () => {
    const db = await setup();
    const mod = suggestMod();
    for (const b of [null, [], { cap: "shell" }, { row: "coder", cap: "nope" }, { row: "coder", cap: "shell", dismissed: "yes" }]) expect((await dismiss(mod, db, b)).status).toBe(400);
    expect((await dismiss(mod, db, { row: "coder", cap: "shell" }, RO)).status).toBe(403);
  });
});
