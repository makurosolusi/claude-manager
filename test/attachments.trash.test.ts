import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blobPath, listFor, putBlob, recordRows, type AttachmentRow } from "../src/attachments/attachments.store.ts";
import { sweepOrphanBlobs } from "../src/attachments/attachments.trash.ts";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { sync } from "../src/ingest/ingest.service.ts";
import { attachmentsModule } from "../src/server/attachments.api.ts";
import { purgeTrash, restoreTrash, TRASH_KEEP_DAYS, trashBatches, trashSessions } from "../src/server/workspace.chats.trash.ts";
import { makeProject } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let db: Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

const DAY = 86_400_000;
const A = "4b0cf840-1111-4222-8333-44445555aaaa"; // test-only chat (session) ids
const B = "4b0cf840-1111-4222-8333-44445555bbbb";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only 1x1 PNG
const OTHER = Buffer.concat([PNG, Buffer.from("x")]); // test-only: a second blob (sniffs as PNG)
const row = (sid: string, uuid: string, bytes: Buffer): AttachmentRow =>
  ({ uuid, idx: 0, manager_id: sid, session_id: sid, kind: "user", sha: sha256Of(bytes), mime: "image/png", name: "a.png", bytes: bytes.byteLength, by: "loopback", at: Date.now() });

/** Two synced chats; A holds a private image and one it shares with B. */
async function setup() {
  const p = makeProject(ctx.home);
  db = p.db;
  for (const sid of [A, B]) {
    const path = join(ctx.claude, "projects", "-proj", `${sid}.jsonl`);
    mkdirSync(join(ctx.claude, "projects", "-proj"), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ sessionId: sid, type: "user", timestamp: new Date().toISOString(), uuid: `u-${sid}`, cwd: p.cwd, message: { role: "user", content: "hi" } })}\n`);
  }
  await sync(db);
  for (const b of [PNG, OTHER]) putBlob(sha256Of(b), b);
  recordRows([row(A, "m-a1", OTHER), { ...row(A, "m-a2", PNG) }, row(B, "m-b1", PNG)]);
  return p.db;
}
const serve = (sha: string) => attachmentsModule.read(undefined as never, new URL(`http://127.0.0.1/api/attachments/${sha}`), new Request("http://127.0.0.1/")) as Promise<Response>;

describe("a chat's images follow it through the trash", () => {
  test("a stored blob no table names yet is served, not kept by the browser; a live one is kept", async () => {
    await setup();
    const lone = Buffer.concat([PNG, Buffer.from("echo")]); // test-only: no row names it
    putBlob(sha256Of(lone), lone);
    const res = await serve(sha256Of(lone));
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    expect((await serve(sha256Of(PNG))).headers.get("cache-control")).toContain("immutable");
  });

  test("trash unlists them but an open page still sees them; restore brings them back", async () => {
    const d = await setup();
    const { batch, trashed } = trashSessions(d, [A], false);
    expect(trashed).toEqual([A]);
    expect(listFor(A).items).toEqual([]);
    const res = await serve(sha256Of(OTHER));
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
    expect((await serve(sha256Of(PNG))).status).toBe(200); // still used by B
    restoreTrash(d, batch);
    expect(listFor(A).items.map((i) => i.uuid).sort()).toEqual(["m-a1", "m-a2"]);
    expect((await serve(sha256Of(OTHER))).status).toBe(200);
  });

  test("emptying the trash deletes an unreferenced blob and keeps a shared one", async () => {
    const d = await setup();
    trashSessions(d, [A], false);
    expect(purgeTrash(new Date(Date.now() + (TRASH_KEEP_DAYS + 1) * DAY))).toBe(1); // as if the batch were past its keep time
    expect(existsSync(blobPath(sha256Of(OTHER)))).toBe(false);
    expect(existsSync(blobPath(sha256Of(PNG)))).toBe(true);
    expect(listFor(B).items.map((i) => i.uuid)).toEqual(["m-b1"]);
  });

  test("purgeTrash is safe from the host's tick: a fresh batch stays, a second call finds nothing, keepDays narrows the wait", async () => {
    const d = await setup();
    const { batch } = trashSessions(d, [A], false);
    expect(purgeTrash()).toBe(0); // a just-deleted chat keeps its Undo
    expect(trashBatches().map((b) => b.batch)).toEqual([batch]);
    const later = new Date(Date.now() + 2 * DAY);
    expect(purgeTrash(later, 1)).toBe(1); // the owner's "older than 1 day"
    expect(purgeTrash(later, 1)).toBe(0);
    expect(trashBatches()).toEqual([]);
    expect(existsSync(blobPath(sha256Of(OTHER)))).toBe(false);
  });
});

describe("the blob store's upkeep", () => {
  test("folder 0700, database, WAL, SHM and blobs 0600", async () => {
    await setup();
    const mode = (p: string) => statSync(p).mode & 0o777;
    const dir = join(ctx.app, "attachments");
    expect(mode(dir)).toBe(0o700);
    for (const f of ["attachments.db", "attachments.db-wal", "attachments.db-shm"]) expect([f, mode(join(dir, f))]).toEqual([f, 0o600]);
    expect(mode(blobPath(sha256Of(PNG)))).toBe(0o600);
  });

  test("a blob no row names is swept once past the grace time; a named or fresh one stays", async () => {
    await setup();
    const lone = Buffer.concat([PNG, Buffer.from("lone")]); // test-only: left by a failed send
    putBlob(sha256Of(lone), lone);
    const logs: string[] = [];
    expect(sweepOrphanBlobs((m) => logs.push(m), DAY)).toBe(0); // all fresh
    expect(sweepOrphanBlobs((m) => logs.push(m), DAY, Date.now() + 2 * DAY)).toBe(1);
    expect(existsSync(blobPath(sha256Of(lone)))).toBe(false);
    expect(existsSync(blobPath(sha256Of(PNG)))).toBe(true);
    expect(existsSync(blobPath(sha256Of(OTHER)))).toBe(true);
    expect(logs).toEqual([]);
  });
});

