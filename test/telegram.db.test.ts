import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTelegramDb, TELEGRAM_SCHEMA_VERSION, telegramDir } from "../src/telegram/telegram.db.ts";
import { HISTORY_MIGRATIONS } from "../src/telegram/telegram.history.ts";

const tables = (db: Database) => db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'tg_%' ORDER BY name").all().map((r) => r.name);
const version = (db: Database) => db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

describe("telegram.db", () => {
  test("creates every table at the latest version, private to the owner", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram", "telegram.db");
    const db = openTelegramDb(path);
    expect(version(db)).toBe(TELEGRAM_SCHEMA_VERSION);
    expect(tables(db)).toEqual(["tg_callbacks", "tg_outbox", "tg_pair_tries", "tg_pairing", "tg_sent", "tg_state"]);
    db.close();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
  });

  test("reopening is idempotent: same version, data kept, no error", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram.db");
    const first = openTelegramDb(path);
    first.run("INSERT INTO tg_state (key, value) VALUES ('offset', '41')");
    first.run("INSERT INTO tg_outbox (kind, text, dedupe, next_at, created_at) VALUES ('approvals', 'Allow?', 'appr:1', 1, 1)");
    first.close();
    const again = openTelegramDb(path);
    expect(version(again)).toBe(TELEGRAM_SCHEMA_VERSION);
    expect(again.query<{ value: string }, []>("SELECT value FROM tg_state WHERE key = 'offset'").get()).toEqual({ value: "41" });
    expect(again.query<{ n: number }, []>("SELECT count(*) AS n FROM tg_outbox").get()).toEqual({ n: 1 });
    again.close();
  });

  test("re-running the v1 SQL on a migrated file is harmless (IF NOT EXISTS guards)", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram.db");
    openTelegramDb(path).close();
    const raw = new Database(path);
    raw.run("PRAGMA user_version = 0"); // as if the version write had been lost after the schema landed
    raw.close();
    const db = openTelegramDb(path);
    expect([version(db), tables(db).length]).toEqual([TELEGRAM_SCHEMA_VERSION, 6]);
    db.close();
  });

  test("schema constraints: one pairing offer, unique outbox dedupe", () => {
    const db = openTelegramDb(join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram.db"));
    db.run("INSERT INTO tg_pairing (id, code, created_at, expires_at) VALUES (1, 'c', 1, 2)");
    expect(() => db.run("INSERT INTO tg_pairing (id, code, created_at, expires_at) VALUES (2, 'd', 1, 2)")).toThrow(/CHECK/);
    db.run("INSERT INTO tg_outbox (kind, text, dedupe, next_at, created_at) VALUES ('done', 'a', 'x', 1, 1)");
    expect(() => db.run("INSERT INTO tg_outbox (kind, text, dedupe, next_at, created_at) VALUES ('done', 'b', 'x', 1, 1)")).toThrow(/UNIQUE/);
    db.run("INSERT INTO tg_outbox (kind, text, next_at, created_at) VALUES ('done', 'c', 1, 1)");
    db.run("INSERT INTO tg_outbox (kind, text, next_at, created_at) VALUES ('done', 'd', 1, 1)"); // no dedupe: never collides
    db.close();
  });

  test("a schema newer than this binary is refused", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram.db");
    const raw = new Database(path, { create: true });
    raw.run(`PRAGMA user_version = ${TELEGRAM_SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => openTelegramDb(path)).toThrow(/newer than this claude-manager/);
  });

  test("another file with its own migrations (history.db): its own tables and version, the same modes, its name in errors", () => {
    const path = join(mkdtempSync(join(tmpdir(), "tg-db-")), "telegram", "history.db");
    const db = openTelegramDb(path, HISTORY_MIGRATIONS);
    expect([version(db), tables(db)]).toEqual([HISTORY_MIGRATIONS.length, ["tg_messages"]]);
    db.close();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const raw = new Database(path);
    raw.run(`PRAGMA user_version = ${HISTORY_MIGRATIONS.length + 1}`);
    raw.close();
    expect(() => openTelegramDb(path, HISTORY_MIGRATIONS)).toThrow(/^history\.db schema v2 is newer than this claude-manager \(v1\)/);
  });

  test("lives under the app dir", () => {
    expect(telegramDir()).toMatch(/[/\\]telegram$/);
  });
});
