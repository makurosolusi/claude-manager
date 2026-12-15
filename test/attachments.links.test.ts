import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { linkMovedChats, LINKS_VERSION, migrateLinks, MOVED_VERSION } from "../src/attachments/attachments.migrate.ts";
import { resolvePage } from "../src/attachments/attachments.resolve.ts";
import { attachmentsDb, attachmentsDir, blobPath, putBlob, recordRows, type AttachmentRow } from "../src/attachments/attachments.store.ts";
import { purgeAttachments } from "../src/attachments/attachments.trash.ts";
import { liveShas, usageBySession, usageOfSessions } from "../src/attachments/attachments.usage.ts";
import { MISSING } from "../src/attachments/attachments.types.ts";
import { followSession, keepEventImages } from "../src/host/chat.images.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { readPage } from "../src/managers/transcript.read.ts";
import { attachmentsModule } from "../src/server/attachments.api.ts";
import { makeChatsModule } from "../src/server/workspace.chats.api.ts";
import { restoreTrash, trashSessions } from "../src/server/workspace.chats.trash.ts";
import { BASE, makeProject, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

const A = "4b0cf840-1111-4222-8333-44445555aaaa"; // test-only session ids
const B = "4b0cf840-1111-4222-8333-44445555bbbb";
const S2 = "4b0cf840-1111-4222-8333-44445555cccc";
const U = "9e0b5e2a-0000-4000-8000-000000000001"; // test-only message uuids
const V = "9e0b5e2a-0000-4000-8000-000000000002";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only 1x1 PNG
const OTHER = Buffer.concat([PNG, Buffer.from("x")]); // test-only second blob
const row = (sid: string, uuid: string, bytes: Buffer): AttachmentRow =>
  ({ uuid, idx: 0, manager_id: sid, session_id: sid, kind: "user", sha: sha256Of(bytes), mime: "image/png", name: null, bytes: bytes.byteLength, by: "loopback", at: Date.now() });
const userLine = (sid: string, uuid: string, cwd: string) =>
  JSON.stringify({ sessionId: sid, type: "user", uuid, cwd, timestamp: new Date().toISOString(), message: { role: "user", content: "look" } });
const HOUR_MS = 3_600_000;
const logPath = (sid: string) => join(ctx.claude, "projects", "-proj", `${sid}.jsonl`);

/** Synced chats; each transcript carries the given message uuids (a fork or resume copy carries its parent's). */
async function setup(chats: [string, string[]][]) {
  const p = makeProject(ctx.home);
  db = p.db;
  mkdirSync(join(ctx.claude, "projects", "-proj"), { recursive: true });
  for (const [sid, uuids] of chats) writeFileSync(logPath(sid), `${[`u-${sid}`, ...uuids].map((u) => userLine(sid, u, p.cwd)).join("\n")}\n`);
  await sync(db);
  for (const b of [PNG, OTHER]) putBlob(sha256Of(b), b);
  return p;
}
const serve = async (sha: string) => {
  const res = await (attachmentsModule.read(undefined as never, new URL(`http://127.0.0.1/api/attachments/${sha}`), new Request("http://127.0.0.1/")) as Promise<Response>);
  return { status: res.status, body: res.status === 200 ? null : await res.json() };
};
const count = (table: string) => attachmentsDb().query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
const userEvent = (uuid: string, bytes: Buffer) => ({ type: "user", uuid, text: "look", images: [{ key: sha256Of(bytes), mime: "image/png", size: bytes.byteLength, data: bytes.toString("base64") }] }) as never;

describe("a live chat keeps the images of messages it shares with a deleted chat", () => {
  test("fork or resume copy: B's history shows A's image; trashing A leaves it live for B", async () => {
    await setup([[A, [U]], [B, [U]]]);
    recordRows([row(A, U, PNG)]);
    const page = resolvePage(readPage(logPath(B), { showUserText: true }), B);
    expect(page.items.find((m) => m.id === U)!.images![0]!.key).toBe(sha256Of(PNG));
    const { batch } = trashSessions(db!, [A], false);
    expect(batch).not.toBe("");
    expect((await serve(sha256Of(PNG))).status).toBe(200);
    expect(resolvePage(readPage(logPath(B), { showUserText: true }), B).items.find((m) => m.id === U)!.images![0]!.key).toBe(sha256Of(PNG));
  });

  test("/clear or a resume under a new id: the new session follows the old one's images", async () => {
    await setup([[A, [U]], [S2, []]]);
    keepEventImages(A, A, userEvent(U, PNG));
    followSession(A, S2);
    keepEventImages(A, S2, userEvent(V, OTHER));
    trashSessions(db!, [A], false);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
    expect((await serve(sha256Of(OTHER))).status).toBe(200);
  });

  test("once every chat showing it is trashed, the answer says why and which batch; Restore brings it back", async () => {
    await setup([[A, [U]], [B, []]]);
    recordRows([row(A, U, PNG)]);
    const { batch } = trashSessions(db!, [A], false);
    expect(await serve(sha256Of(PNG))).toEqual({ status: 404, body: { error: MISSING.trashed, reason: "trashed", batch, sessions: [A] } });
    restoreTrash(db!, batch);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
  });

  test("one message trashed in two batches: Undo of the first still brings its image back", async () => {
    await setup([[A, [U]], [B, [U]]]);
    recordRows([row(A, U, PNG), row(B, U, PNG)]);
    const first = trashSessions(db!, [A], false).batch;
    const second = trashSessions(db!, [B], false).batch;
    expect((await serve(sha256Of(PNG))).body).toMatchObject({ batch: second, sessions: [B] });
    restoreTrash(db!, first);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
    restoreTrash(db!, second);
    expect([count("trashed_rows"), count("trashed_links"), count("trashed_attachments"), count("message_attachments"), count("attachment_links")]).toEqual([0, 0, 0, 1, 2]);
  });

  test("the trash key holds the batch: a message deleted, recorded again and deleted again keeps both batches", async () => {
    await setup([[A, [U]], [B, [U]]]);
    recordRows([row(A, U, PNG)]);
    const first = trashSessions(db!, [A], false).batch;
    recordRows([row(B, U, PNG)]);
    trashSessions(db!, [B], false);
    expect(count("trashed_rows")).toBe(2);
    restoreTrash(db!, first);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
  });

  test("Empty archive skips no image a live chat links: the archived pre-/clear session goes, the image stays", async () => {
    const p = await setup([[A, [U]], [S2, []]]);
    keepEventImages(A, A, userEvent(U, PNG));
    followSession(A, S2);
    // Archived by hand, and quiet for an hour (not "active a moment ago").
    db!.run("UPDATE sessions SET last_ts = ?, archived_at = ? WHERE id = ?", [new Date(Date.now() - HOUR_MS).toISOString(), new Date().toISOString(), A]);
    const req = new Request(`${BASE}/api/workspace/chats/trash`, { method: "POST", body: JSON.stringify({ root: p.cwd, archived: true }), headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" } });
    const res = await makeChatsModule(async () => ({ managers: [] })).write(req, db!, "/api/workspace/chats/trash", RW, PORT);
    expect(((await res.json()) as { trashed: string[] }).trashed).toEqual([A]);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
    expect(usageOfSessions([S2])).toEqual({ count: 1, bytes: PNG.byteLength });
  });
});

describe("purge", () => {
  test("drops only rows no chat links, live or trashed, then only blobs no row names", async () => {
    await setup([[A, [U, V]], [B, [V]], [S2, [U]]]);
    recordRows([row(A, U, PNG), row(A, V, OTHER), row(S2, U, PNG)]); // U: A and S2; V: A only, and B shows the same blob in its own message
    recordRows([{ ...row(B, "v-b", OTHER) }]);
    const first = trashSessions(db!, [A], false).batch; // V's row goes; U stays live for S2
    const second = trashSessions(db!, [S2], false).batch; // now U's row goes too
    expect(purgeAttachments(first)).toBe(0); // V's blob is still named by B's row; U is still in the second batch
    expect(count("trashed_rows")).toBe(1);
    expect(existsSync(blobPath(sha256Of(OTHER)))).toBe(true);
    expect(liveShas()).toEqual(new Set([sha256Of(OTHER)]));
    expect(purgeAttachments(second)).toBe(1);
    expect(existsSync(blobPath(sha256Of(PNG)))).toBe(false);
    expect([count("trashed_rows"), count("trashed_links"), count("trashed_attachments")]).toEqual([0, 0, 0]);
    expect(usageBySession()).toEqual(new Map([[B, { count: 1, bytes: OTHER.byteLength }]]));
  });
});

/** An older binary's blob refcount (48b30677 attachments.trash.ts `refs`): it knows only these two tables. */
const oldRefs = (sha: string) => attachmentsDb().query<{ n: number }, [string, string]>(
  "SELECT (SELECT COUNT(*) FROM message_attachments WHERE sha = ?) + (SELECT COUNT(*) FROM trashed_attachments WHERE sha = ?) AS n").get(sha, sha)!.n;

describe("a downgrade after a Delete", () => {
  test("the older binary's sweep still sees every trashed image: each trashed row is mirrored in the first trash table", async () => {
    await setup([[A, [U]], [B, [U]]]);
    recordRows([row(A, U, PNG)]);
    const first = trashSessions(db!, [A], false).batch;
    expect(oldRefs(sha256Of(PNG))).toBeGreaterThan(0);
    recordRows([row(B, U, PNG)]);
    const second = trashSessions(db!, [B], false).batch; // the same image in a second batch: the mirror keeps one row
    expect([count("trashed_rows"), count("trashed_attachments")]).toEqual([2, 1]);
    purgeAttachments(first);
    expect(oldRefs(sha256Of(PNG))).toBeGreaterThan(0); // the second batch still holds it
    restoreTrash(db!, second);
    expect([count("trashed_rows"), count("trashed_attachments"), oldRefs(sha256Of(PNG))]).toEqual([0, 0, 1]);
  });

  test("a chat an older binary deleted gets Restore: the answer names its batch from the first trash table", async () => {
    await setup([[A, [U]]]);
    const batch = "20261201T000000000Z-aaaa0000"; // test-only: written as the older binary did, with no trashed_rows
    const r = row(A, U, PNG);
    attachmentsDb().query("INSERT INTO trashed_attachments (batch, uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(batch, r.uuid, r.idx, r.manager_id, r.session_id, r.kind, r.sha, r.mime, r.name, r.bytes, r.by, r.at);
    expect((await serve(sha256Of(PNG))).body).toMatchObject({ reason: "trashed", batch, sessions: [A] });
  });
});

describe("chats that moved session before the upgrade", () => {
  test("host start links a /clear chat's earlier messages to its current session once; trashing the old session keeps the image", async () => {
    await setup([[A, [U]], [S2, []]]);
    recordRows([row(A, U, PNG)]); // recorded by chat A in session A; then /clear moved it to S2 with no link (the older binary)
    const chats = [{ id: A, sessionId: S2 }, { id: B }];
    expect(linkMovedChats(attachmentsDb(), chats)).toBe(1);
    expect(linkMovedChats(attachmentsDb(), chats)).toBe(0); // once: user_version
    expect(attachmentsDb().query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(MOVED_VERSION);
    trashSessions(db!, [A], false);
    expect((await serve(sha256Of(PNG))).status).toBe(200);
  });
});

/** The schema before links (copied from 48b30677): what an older binary creates and reads. */
const OLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS message_attachments (uuid TEXT NOT NULL, idx INTEGER NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','tool')), sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, bytes INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uuid, idx));
CREATE TABLE IF NOT EXISTS trashed_attachments (batch TEXT NOT NULL, uuid TEXT NOT NULL, idx INTEGER NOT NULL, manager_id TEXT NOT NULL, session_id TEXT NOT NULL,
  kind TEXT NOT NULL, sha TEXT NOT NULL, mime TEXT NOT NULL, name TEXT, bytes INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uuid, idx));`;

describe("migration of an older attachments.db", () => {
  test("links every row to its session and copies the old trash (kept as the mirror), losing nothing; a second run changes nothing; an older binary still reads it", () => {
    mkdirSync(attachmentsDir(), { recursive: true });
    const path = join(attachmentsDir(), "attachments.db");
    const old = new Database(path, { create: true });
    old.run(OLD_SCHEMA);
    const ins = (t: string, batch: string | null, r: AttachmentRow) => old.query(`INSERT INTO ${t} (${batch ? "batch, " : ""}uuid, idx, manager_id, session_id, kind, sha, mime, name, bytes, by, at) VALUES (${batch ? "?, " : ""}?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(...(batch ? [batch] : []), r.uuid, r.idx, r.manager_id, r.session_id, r.kind, r.sha, r.mime, r.name, r.bytes, r.by, r.at);
    ins("message_attachments", null, row(A, U, PNG));
    ins("trashed_attachments", "20261201T000000000Z-aaaa0000", row(B, V, OTHER));
    old.close();
    for (const b of [PNG, OTHER]) putBlob(sha256Of(b), b);

    const d = attachmentsDb();
    const snapshot = () => [count("message_attachments"), count("attachment_links"), count("trashed_rows"), count("trashed_links"), count("trashed_attachments")];
    expect(snapshot()).toEqual([1, 1, 1, 1, 1]);
    expect(d.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(LINKS_VERSION);
    migrateLinks(d);
    expect(snapshot()).toEqual([1, 1, 1, 1, 1]);
    expect(existsSync(blobPath(sha256Of(PNG))) && existsSync(blobPath(sha256Of(OTHER)))).toBe(true);

    const older = new Database(path); // as the previous binary opens it: its schema statements and reads still work
    older.run(OLD_SCHEMA);
    expect(older.query<{ uuid: string }, []>("SELECT uuid FROM message_attachments").all()).toEqual([{ uuid: U }]);
    older.close();
  });
});
