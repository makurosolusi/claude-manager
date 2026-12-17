import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { migrateToV4 } from "../src/db.migrate.v4.ts";
import { migrateToV5 } from "../src/db.migrate.v5.ts";
import { purgeTrash } from "../src/items.admin.store.ts";
import { startTrashSweep } from "../src/trash.sweep.ts";
import { ADMIN, makeServer } from "./helpers.ts";
import { seed } from "./items.helpers.ts";

let s: ReturnType<typeof makeServer>;
const dirs: string[] = [];
const fresh = () => (s = makeServer());
afterEach(() => { s?.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const post = (path: string, body: unknown) => s.call("POST", path, { token: ADMIN, body });
const count = () => (s.db.query("SELECT COUNT(*) AS n FROM feedback").get() as { n: number }).n;
const DAY = 24 * 60 * 60 * 1000;

describe("trash purge", () => {
  test("deletes items trashed more than 30 days ago (with their occurrences), keeps newer trash and everything else", () => {
    fresh();
    const now = 100 * DAY;
    const old = seed(s.db, { status: "trashed", trashedAt: now - 31 * DAY });
    const recent = seed(s.db, { status: "trashed", trashedAt: now - 29 * DAY });
    const live = seed(s.db, { createdAt: 1 });
    s.db.run("INSERT INTO occurrence (feedback_id, body, cm_version, os, device, created_at) VALUES (?, 'b', '1', 'x', 'd', 1)", [old]);
    expect(purgeTrash(s.db, now)).toBe(1);
    const ids = (s.db.query("SELECT id FROM feedback ORDER BY id").all() as { id: number }[]).map((r) => r.id);
    expect(ids).toEqual([recent, live]);
    expect((s.db.query("SELECT COUNT(*) AS n FROM occurrence").get() as { n: number }).n).toBe(0);
  });

  test("the sweep purges once at start and the stop function ends it", () => {
    fresh();
    seed(s.db, { status: "trashed", trashedAt: 1 });
    const keep = seed(s.db);
    const logs: string[] = [];
    const stop = startTrashSweep(s.db, (l) => logs.push(l));
    expect(count()).toBe(1);
    expect((s.db.query("SELECT id FROM feedback").get() as { id: number }).id).toBe(keep);
    expect(logs).toEqual(["trash sweep: purged 1 item(s)"]);
    stop();
  });
});

describe("POST /v1/admin/clean", () => {
  test("a dry run previews the count and up to 20 samples and changes nothing", async () => {
    fresh();
    for (let i = 0; i < 25; i++) seed(s.db, { project: "spam-p" });
    seed(s.db, { project: "keep" });
    const r = (await (await post("/v1/admin/clean", { filter: { project: "spam-p" }, dryRun: true })).json()) as any;
    expect(r).toMatchObject({ dryRun: true, count: 25 });
    expect(r.samples).toHaveLength(20);
    expect(r.samples.every((x: { project: string }) => x.project === "spam-p")).toBe(true);
    expect(s.db.query("SELECT COUNT(*) AS n FROM feedback WHERE status = 'trashed'").get()).toEqual({ n: 0 });
    // A missing dryRun is a preview, never an apply.
    expect(((await (await post("/v1/admin/clean", { filter: { project: "spam-p" } })).json()) as any).dryRun).toBe(true);
    expect(s.db.query("SELECT COUNT(*) AS n FROM feedback WHERE status = 'trashed'").get()).toEqual({ n: 0 });
  });

  test("apply trashes the matches (restorable), never deletes, and skips what is already trashed", async () => {
    fresh();
    const a = seed(s.db, { kind: "idea", updatedAt: 1, status: "done" });
    seed(s.db, { kind: "idea", status: "trashed", trashedAt: 7 });
    seed(s.db, { kind: "bug", updatedAt: 1 });
    const r = (await (await post("/v1/admin/clean", { filter: { kind: "idea" }, dryRun: false })).json()) as any;
    expect(r).toEqual({ dryRun: false, trashed: 1 });
    expect(count()).toBe(3);
    expect(s.db.query("SELECT status, trashed_from FROM feedback WHERE id = ?").get(a)).toEqual({ status: "trashed", trashed_from: "done" });
    expect(((await (await post("/v1/admin/items/restore", { ids: [a] })).json()) as any).restored).toBe(1);
    const old = (await (await post("/v1/admin/clean", { filter: { olderThanDays: 30 }, dryRun: true })).json()) as any;
    expect(old.count).toBe(1);
  });

  test("rejects an empty filter, a filter on the trash and a bad dryRun", async () => {
    fresh();
    seed(s.db);
    for (const body of [{ filter: {} }, { filter: { status: "trash" } }, { filter: { kind: "bug" }, dryRun: "no" }, { dryRun: true }, { filter: { olderThanDays: -1 } }, { filter: { olderThanDays: 0 } }, { filter: { olderThanDays: "0" } }]) {
      expect((await post("/v1/admin/clean", body)).status).toBe(400);
    }
    expect(s.db.query("SELECT COUNT(*) AS n FROM feedback WHERE status = 'trashed'").get()).toEqual({ n: 0 });
  });
});

describe("GET /v1/admin/export", () => {
  test("streams NDJSON in several chunks, one full item per line, trashed included, filterable, no hashes", async () => {
    fresh();
    for (let i = 0; i < 450; i++) seed(s.db, { project: i % 2 ? "odd" : "even", clientId: `c${i}` });
    seed(s.db, { status: "trashed", trashedAt: 3, project: "even" });
    const res = await s.call("GET", "/v1/admin/export", { token: ADMIN });
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = res.body!.getReader();
    const chunks: string[] = [];
    for (let c = await reader.read(); !c.done; c = await reader.read()) chunks.push(new TextDecoder().decode(c.value));
    expect(chunks.length).toBeGreaterThan(1);
    const lines = chunks.join("").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(451);
    expect(lines[0]).toMatchObject({ body: "body", clientId: "c0", device: "phone", labels: [] });
    expect(lines.some((l) => l.status === "trashed")).toBe(true);
    expect(JSON.stringify(lines[0])).not.toMatch(/sender|ip_?hash/i);
    const odd = (await (await s.call("GET", "/v1/admin/export?project=odd", { token: ADMIN })).text()).trim().split("\n");
    expect(odd).toHaveLength(225);
    expect((await s.call("GET", "/v1/admin/export?kind=zzz", { token: ADMIN })).status).toBe(400);
    expect(await (await s.call("GET", "/v1/admin/export?project=none", { token: ADMIN })).text()).toBe("");
  });
});

describe("POST /v1/admin/import", () => {
  const entry = (n: number, extra: object = {}) => ({ kind: "bug", title: `imp ${n}`, body: "b", clientId: `imp-${n}`, ...extra });
  const send = async (raw: string) => s.call("POST", "/v1/admin/import", { token: ADMIN, raw });

  test("takes a JSON array or NDJSON, counts added, skipped and invalid, and de-duplicates by clientId", async () => {
    fresh();
    const r1 = await send(JSON.stringify([entry(1), entry(2), { kind: "nope", title: "x" }, "junk", entry(1)]));
    expect(await r1.json()).toEqual({ added: 2, skipped: 1, invalid: 2 });
    const nd = [entry(2), entry(3, { status: "done", labels: ["a"], count: 4, createdAt: 77 })].map((e) => JSON.stringify(e)).join("\n") + "\n\n{broken\n";
    expect(await (await send(nd)).json()).toEqual({ added: 1, skipped: 1, invalid: 1 });
    expect(s.db.query("SELECT status, labels, count, created_at, device FROM feedback WHERE client_id = 'imp-3'").get()).toEqual({ status: "done", labels: '["a"]', count: 4, created_at: 77, device: "import" });
    expect(count()).toBe(3);
  });

  test("re-importing an export adds nothing, with or without a clientId, and gives new rows new ids", async () => {
    fresh();
    seed(s.db, { clientId: "keep-1", title: "with cid" });
    seed(s.db, { title: "without cid", createdAt: 55, status: "trashed", trashedAt: 9 });
    const out = await (await s.call("GET", "/v1/admin/export", { token: ADMIN })).text();
    expect(await (await send(out)).json()).toEqual({ added: 0, skipped: 2, invalid: 0 });
    const other = makeServer();
    try {
      const into = await other.call("POST", "/v1/admin/import", { token: ADMIN, raw: out });
      expect(await into.json()).toEqual({ added: 2, skipped: 0, invalid: 0 });
      expect(other.db.query("SELECT status, trashed_at FROM feedback WHERE title = 'without cid'").get()).toEqual({ status: "trashed", trashed_at: 9 });
    } finally {
      other.close();
    }
  });

  test("the claim follows the status and count is capped", async () => {
    fresh();
    const r = await send(JSON.stringify([
      entry(1, { status: "claimed" }),
      entry(2, { status: "claimed", claimedBy: "bob", claimedAt: 50 }),
      entry(3, { status: "done", claimedBy: "bob", claimedAt: 50 }),
      entry(4, { status: "trashed", claimedBy: "bob" }),
      entry(5, { count: 100_001 }),
      entry(6, { count: 100_000 }),
    ]));
    expect(await r.json()).toEqual({ added: 4, skipped: 0, invalid: 2 });
    const row = (c: string) => s.db.query("SELECT status, claimed_by, claimed_at, count FROM feedback WHERE client_id = ?").get(c);
    expect(row("imp-2")).toMatchObject({ status: "claimed", claimed_by: "bob", claimed_at: 50 });
    expect(row("imp-3")).toMatchObject({ status: "done", claimed_by: null, claimed_at: null });
    expect(row("imp-4")).toMatchObject({ status: "trashed", claimed_by: null });
    expect(row("imp-6")).toMatchObject({ count: 100_000 });
  });

  test("is capped at 1000 items: 1000 pass, 1001 are refused whole", async () => {
    fresh();
    const many = (n: number) => Array.from({ length: n }, (_, i) => entry(i));
    const over = await send(JSON.stringify(many(1001)));
    expect(over.status).toBe(413);
    expect(count()).toBe(0);
    expect(await (await send(many(1000).map((e) => JSON.stringify(e)).join("\n"))).json()).toEqual({ added: 1000, skipped: 0, invalid: 0 });
    expect((await send("")).status).toBe(400);
    expect((await send("[1,")).status).toBe(400);
  });
});

describe("migration v5", () => {
  const V4_ROWS = `CREATE TABLE feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', note TEXT, count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, client_id TEXT);
    CREATE TABLE occurrence (id INTEGER PRIMARY KEY AUTOINCREMENT, feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE, body TEXT NOT NULL, cm_version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL, client_id TEXT);
    INSERT INTO feedback (kind,title,body,cm_version,os,device,fingerprint,status,created_at,updated_at) VALUES
     ('bug','a','b','1','x','phone','fp-aaaaaaaa','new',1,1), ('bug','b','b','1','x','phone','fp-bbbbbbbb','new',2,2);`;

  function v4db() {
    const dir = mkdtempSync(join(tmpdir(), "fb-mig5-"));
    dirs.push(dir);
    const raw = new Database(join(dir, "feedback.db"));
    raw.exec(V4_ROWS);
    migrateToV4(raw);
    // An item trashed through the v4 PATCH carried no trash date when written by an earlier build.
    raw.run("UPDATE feedback SET status = 'trashed', trashed_at = NULL, updated_at = 42 WHERE id = 2");
    raw.run("PRAGMA user_version = 4");
    raw.close();
    return dir;
  }
  const state = (db: Database) => ({
    rows: db.query("SELECT id, title, status, trashed_at, trashed_from FROM feedback ORDER BY id").all(),
    version: (db.query("PRAGMA user_version").get() as { user_version: number }).user_version,
    indexes: (db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'feedback_%' ORDER BY name").all() as { name: string }[]).map((i) => i.name),
  });

  test("from v4 data keeps every row, adds trashed_from and the indexes, backfills the trash date; running it twice changes nothing", () => {
    const dir = v4db();
    const db = openDb(dir);
    const first = state(db);
    expect(first.version).toBe(7);
    expect(first.rows).toEqual([
      { id: 1, title: "a", status: "new", trashed_at: null, trashed_from: null },
      { id: 2, title: "b", status: "trashed", trashed_at: 42, trashed_from: null },
    ]);
    expect(first.indexes).toEqual(expect.arrayContaining(["feedback_trashed", "feedback_client_id", "feedback_updated", "feedback_count"]));
    migrateToV5(db);
    migrateToV5(db);
    expect(state(db)).toEqual(first);
    db.close();
    const again = openDb(dir);
    expect(state(again)).toEqual(first);
    again.close();
  });
});
