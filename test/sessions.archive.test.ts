import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb, SCHEMA_VERSION } from "../src/db/db.schema.ts";
import { archiveSessions, forgetSessions, forgottenIds, NotArchivedError, notArchived, sessionIds, unarchiveSessions } from "../src/db/sessions.archive.repository.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: synthetic transcripts shaped like Claude Code's JSONL, never real logs.
const ctx = useTempHome();
const KEEP = "aaaaaaaa-0000-0000-0000-000000000001";
const GONE = "bbbbbbbb-0000-0000-0000-000000000002";
const TABLES = ["sessions", "requests", "agents", "tool_calls", "prompts", "compactions"] as const;
let db: Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const log = (sid: string) => join(ctx.claude, "projects", "-work-app", `${sid}.jsonl`);
const agentLog = (sid: string) => join(ctx.claude, "projects", "-work-app", sid, "subagents", "agent-x1.jsonl");
let seq = 0;
const entry = (sid: string, o: Record<string, unknown>) => ({
  sessionId: sid,
  timestamp: new Date(Date.UTC(2026, 10, 20, 10, 0, seq++)).toISOString(),
  uuid: `u-${sid}-${seq}`,
  cwd: "/work/app",
  ...o,
});
const transcript = (sid: string) => [
  entry(sid, { type: "user", message: { role: "user", content: "hello" } }),
  entry(sid, {
    type: "assistant",
    message: { id: `msg-${sid}`, model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "tool_use", id: `tu-${sid}`, name: "Read", input: {} }] },
  }),
  entry(sid, { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto" } }),
];
function write(path: string, entries: unknown[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}
function seedTranscripts() {
  for (const sid of [KEEP, GONE]) write(log(sid), transcript(sid));
  write(agentLog(GONE), [entry(GONE, { type: "assistant", message: { id: "msg-agent", model: "claude-haiku-5-5", usage: { input_tokens: 1, output_tokens: 1 } } })]);
}
const rowsFor = (sid: string) =>
  Object.fromEntries(TABLES.map((t) => [t, db!.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM ${t} WHERE ${t === "sessions" ? "id" : "session_id"} = ?`).get(sid)!.n]));
const version = (d: Database) => d.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
const columns = (d: Database) => d.query<{ name: string }, []>("SELECT name FROM pragma_table_info('sessions')").all().map((c) => c.name);

describe("migration 5", () => {
  test("upgrades a v4 DB and is idempotent", () => {
    const first = openDb();
    first.run("INSERT INTO sessions (id, last_ts) VALUES ('s1', '2026-11-01T00:00:00Z')");
    first.run("DROP TABLE forgotten_sessions");
    first.run("ALTER TABLE sessions DROP COLUMN archived_at");
    first.run("PRAGMA user_version = 4");
    expect(columns(first)).not.toContain("archived_at");
    first.close();
    for (let i = 0; i < 2; i++) {
      const again = openDb();
      expect(version(again)).toBe(SCHEMA_VERSION);
      expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(5); // later migrations append after this one
      expect(columns(again)).toContain("archived_at");
      expect(again.query("SELECT id, archived_at FROM sessions").all()).toEqual([{ id: "s1", archived_at: null }]); // existing rows stay active
      expect(again.query("SELECT COUNT(*) AS n FROM forgotten_sessions").get()).toEqual({ n: 0 });
      again.close();
    }
  });

  test("re-running the step on a DB that already has the column does not fail", () => {
    const d = openDb();
    d.run("PRAGMA user_version = 4");
    d.close();
    const again = openDb();
    expect(version(again)).toBe(SCHEMA_VERSION);
    again.close();
  });
});

describe("archive repository", () => {
  test("archive / unarchive count only real changes; unknown ids count 0", async () => {
    seedTranscripts();
    db = openDb();
    await sync(db);
    expect(archiveSessions(db, [KEEP, "nope"])).toBe(1);
    expect(archiveSessions(db, [KEEP])).toBe(0);
    expect(notArchived(db, [KEEP, GONE, "nope"], false)).toEqual([GONE, "nope"]);
    expect(unarchiveSessions(db, [KEEP, GONE])).toBe(1);
    expect(notArchived(db, [KEEP], false)).toEqual([KEEP]);
  });

  test("an empty session counts as archived only while the empty rule is on", () => {
    db = openDb();
    db.run("INSERT INTO sessions (id, last_ts) VALUES ('empty', '2026-11-01T00:00:00Z')");
    expect(notArchived(db, ["empty"], true)).toEqual([]);
    expect(notArchived(db, ["empty"], false)).toEqual(["empty"]);
  });

  test("sessionIds rejects non-strings, empty and over-long ids and dedupes", () => {
    expect(sessionIds(["a", "a", "b"], "ids")).toEqual(["a", "b"]);
    for (const bad of ["a", [1], [""], ["x".repeat(201)], [null]]) expect(() => sessionIds(bad, "ids")).toThrow("ids:");
  });

  test("forget refuses a non-archived id and changes nothing", async () => {
    seedTranscripts();
    db = openDb();
    await sync(db);
    archiveSessions(db, [GONE]);
    const before = rowsFor(GONE);
    let err: unknown;
    try {
      forgetSessions(db, [GONE, KEEP], false);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NotArchivedError);
    expect((err as NotArchivedError).ids).toEqual([KEEP]);
    expect(rowsFor(GONE)).toEqual(before);
    expect(forgottenIds(db).size).toBe(0);
  });

  test("forget deletes every session-keyed row in one go and sync never brings it back, even on a forced re-read", async () => {
    seedTranscripts();
    db = openDb();
    await sync(db);
    expect(rowsFor(GONE)).toEqual({ sessions: 1, requests: 2, agents: 1, tool_calls: 1, prompts: 1, compactions: 1 });
    const kept = rowsFor(KEEP);
    archiveSessions(db, [GONE]);
    expect(forgetSessions(db, [GONE], false)).toBe(1);
    const zero = { sessions: 0, requests: 0, agents: 0, tool_calls: 0, prompts: 0, compactions: 0 };
    expect(rowsFor(GONE)).toEqual(zero);
    expect([...forgottenIds(db)]).toEqual([GONE]);

    await sync(db);
    expect(rowsFor(GONE)).toEqual(zero);
    db.run("UPDATE files SET ino = -1"); // force every file to be re-read from byte 0
    const r = await sync(db);
    expect(r.changed).toBe(3);
    expect(rowsFor(GONE)).toEqual(zero);
    expect(rowsFor(KEEP)).toEqual(kept); // other sessions re-ingest as before
  });
});
