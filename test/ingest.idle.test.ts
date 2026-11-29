import { Database as SqliteDb, type Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { pricingVersion } from "../src/ingest/pricing.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

// test-only transcript lines
let seq = 0;
const assistant = (sid: string, id: string, model = "claude-sonnet-5-5") =>
  JSON.stringify({
    sessionId: sid, type: "assistant", timestamp: new Date(Date.UTC(2026, 10, 20, 10, 0, seq++)).toISOString(), uuid: `u-${seq}`, cwd: "/work/app",
    requestId: `req-${id}`, message: { id, model, usage: { input_tokens: 1, output_tokens: 1 }, content: [], stop_reason: "end_turn" },
  });
const log = (sid: string) => join(ctx.claude, "projects", "-work-app", `${sid}.jsonl`);
const put = (path: string, lines: string[]) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
};

/** Every statement `db` prepares while `fn` runs, flagged when its plan scans a whole table (a `SCAN t` step). */
async function scansDuring(d: Database, fn: () => Promise<unknown>): Promise<{ queries: number; fullScans: string[] }> {
  const sqls: string[] = [];
  const query = d.query.bind(d);
  const prepare = d.prepare.bind(d);
  const q = spyOn(d, "query").mockImplementation(((sql: string) => (sqls.push(sql), query(sql))) as never); // Database.query takes only the SQL
  const p = spyOn(d, "prepare").mockImplementation(((sql: string, ...rest: never[]) => (sqls.push(sql), prepare(sql, ...rest))) as never);
  try {
    await fn();
  } finally {
    q.mockRestore();
    p.mockRestore();
  }
  // Plans come from a second connection: EXPLAIN on the sync's own connection would leave a statement open mid-transaction.
  const side = new SqliteDb(d.filename, { readonly: true });
  const fullScans = sqls.filter((sql) => {
    if (!/^\s*(SELECT|DELETE|UPDATE|WITH)/i.test(sql)) return false;
    const plan = side.prepare<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`).all();
    return plan.some((r) => /^SCAN (requests|policy_decisions|sessions|files|tool_calls|prompts)\b/.test(r.detail));
  });
  side.close();
  return { queries: sqls.length, fullScans };
}

test("an idle sync runs no full-table query", async () => {
  put(log("s1"), [assistant("s1", "m1"), assistant("s1", "m2", "claude-opus-9-9")]);
  writeFileSync(join(ctx.claude, ".claude.json"), JSON.stringify({ additionalModelCostsCache: {} }));
  db = openDb();
  await sync(db);
  await sync(db);
  const idle = await scansDuring(db, () => sync(db!));
  console.log(`idle sync: ${idle.queries} statements, ${idle.fullScans.length} full-table scans`);
  expect(idle.fullScans).toEqual([]);
  // A tick that appends rows only reads the new rows for its count and unpriced list.
  appendFileSync(log("s1"), `${assistant("s1", "m3", "claude-opus-9-8")}\n`);
  let r: Awaited<ReturnType<typeof sync>> | undefined;
  const busy = await scansDuring(db, async () => (r = await sync(db!)));
  expect(busy.fullScans).toEqual([]);
  expect(r).toMatchObject({ newRequests: 1, unpriced: ["claude-opus-9-8", "claude-opus-9-9"] });
});

test("after idle ticks an appended line and a brand-new session file are still picked up", async () => {
  put(log("s1"), [assistant("s1", "m1")]);
  db = openDb();
  await sync(db);
  expect((await sync(db)).changed).toBe(0);
  appendFileSync(log("s1"), `${assistant("s1", "m2")}\n`);
  put(log("s2"), [assistant("s2", "m3", "claude-opus-9-9")]);
  const r = await sync(db);
  expect(r).toMatchObject({ files: 2, changed: 2, newRequests: 2, unpriced: ["claude-opus-9-9"] });
  // A subagent transcript in a session dir that did not exist before.
  put(join(ctx.claude, "projects", "-work-app", "s2", "subagents", "agent-a1.jsonl"), [assistant("s2", "m4")]);
  expect(await sync(db)).toMatchObject({ files: 3, newRequests: 1 });
});

test("the pricing version ignores key order at every level", () => {
  const r = { inputTokens: 1, outputTokens: 2, promptCacheWriteTokens: 3, promptCacheWrite1hTokens: 4, promptCacheReadTokens: 5 };
  const reordered = { promptCacheReadTokens: 5, promptCacheWrite1hTokens: 4, promptCacheWriteTokens: 3, outputTokens: 2, inputTokens: 1 };
  expect(pricingVersion({ a: r, b: r })).toBe(pricingVersion({ b: reordered, a: reordered }));
  expect(pricingVersion({ a: r })).not.toBe(pricingVersion({ a: { ...r, inputTokens: 9 } }));
});

test("a pricing change re-prices every row across several batches, without SELECT *", async () => {
  put(log("s1"), [assistant("s1", "m0", "claude-opus-9-9")]);
  db = openDb();
  await sync(db);
  const n = 4500; // over two RECOMPUTE_BATCH batches
  const ins = db.query(`INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, pricing_version, is_sidechain)
    VALUES (?, 's1', '2026-11-20T10:00:00.000Z', 'claude-opus-9-9', 1000000, 0, 0, 0, 0, 0, 0, 'old', 0)`);
  db.transaction(() => { for (let i = 0; i < n; i++) ins.run(`x${i}`); })();
  const rates = { inputTokens: 2, outputTokens: 0, promptCacheWriteTokens: 0, promptCacheWrite1hTokens: 0, promptCacheReadTokens: 0 };
  writeFileSync(join(ctx.claude, ".claude.json"), JSON.stringify({ additionalModelCostsCache: { "claude-opus-9-9": rates } }));
  const sqls: string[] = [];
  const query = db.query.bind(db);
  const spy = spyOn(db, "query").mockImplementation(((sql: string) => (sqls.push(sql), query(sql))) as never);
  const r = await sync(db);
  spy.mockRestore();
  expect(r.recomputed).toBe(n + 1);
  expect(sqls.some((s) => /SELECT \*/.test(s))).toBe(false);
  const after = db.query<{ stale: number; c: number }, []>("SELECT SUM(pricing_version = 'old') AS stale, SUM(cost_usd) AS c FROM requests").get()!;
  expect(after.stale).toBe(0);
  expect(after.c).toBeCloseTo(2 * n, 3);
});

test("an unchanged .claude.json is not re-read, and a pricing change still re-prices", async () => {
  put(log("s1"), [assistant("s1", "m1", "claude-opus-9-9")]);
  const state = join(ctx.claude, ".claude.json");
  writeFileSync(state, JSON.stringify({ additionalModelCostsCache: {} }));
  db = openDb();
  await sync(db);
  const file = spyOn(Bun, "file");
  await sync(db);
  expect(file.mock.calls.filter(([p]) => String(p) === state)).toEqual([]);
  file.mockRestore();
  const rates = { inputTokens: 1e6, outputTokens: 0, promptCacheWriteTokens: 0, promptCacheWrite1hTokens: 0, promptCacheReadTokens: 0 };
  writeFileSync(state, JSON.stringify({ additionalModelCostsCache: { "claude-opus-9-9": rates }, pad: "size changes" }));
  const r = await sync(db);
  expect(r).toMatchObject({ recomputed: 1, unpriced: [] });
  expect(db.query<{ c: number }, []>("SELECT cost_usd AS c FROM requests").get()!.c).toBe(1);
});
