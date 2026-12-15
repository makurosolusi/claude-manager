import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanPlan, runClean, storageLockPath, storageTick } from "../src/attachments/attachments.clean.ts";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { markOrphans, ORPHAN_MASS_MIN_CHATS } from "../src/attachments/attachments.orphans.ts";
import { presentSessions } from "../src/attachments/attachments.present.ts";
import { attachmentsDb, blobPath, linkRows as linkRowsTo, putBlob, rowsFor } from "../src/attachments/attachments.store.ts";
import { restoreAttachments, trashAttachments } from "../src/attachments/attachments.trash.ts";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { CliError } from "../src/cli.error.ts";
import { vaultDir } from "../src/host/vault.ts";
import { trashRoot } from "../src/server/workspace.chats.trash.ts";
import { withFileLock } from "../src/storage/file.lock.ts";
import { blob, DAY, image, sid, transcript } from "./attachments.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const T0 = Date.now();
const HOUR = 3_600_000;
const A = sid(1); // gone: no transcript
const P = sid(2); // present
const Q = sid(3); // present
const logs: string[] = [];
const log = (m: string) => void logs.push(m);
const marks = () => attachmentsDb().query<{ uuid: string; since: number }, []>("SELECT uuid, since FROM attachment_orphans ORDER BY uuid").all();

/** Chat A is gone; P and Q have transcripts. A's image `gone` is its own; `shared` is also shown by P. */
function setup() {
  transcript(ctx.claude, P);
  transcript(ctx.claude, Q);
  const gone = blob(1);
  const shared = blob(2);
  image(A, "a1", gone);
  image(A, "a2", shared);
  image(P, "p1", shared);
  image(Q, "q1", blob(3));
  return { gone, shared };
}

describe("orphans", () => {
  test("marked on the first tick, kept at 6d23h, removed at 7d; a file a live row names stays", async () => {
    const { gone, shared } = setup();
    await storageTick(log, T0);
    expect(marks().map((m) => m.uuid)).toEqual(["a1", "a2"]);
    await storageTick(log, T0 + 7 * DAY - HOUR);
    expect(rowsFor(["a1", "a2"]).size).toBe(2);
    const r = await storageTick(log, T0 + 7 * DAY);
    expect(r.orphans).toBe(1);
    expect(rowsFor(["a1", "a2"]).size).toBe(0);
    expect(existsSync(blobPath(gone.sha))).toBe(false);
    expect(existsSync(blobPath(shared.sha))).toBe(true);
    expect(rowsFor(["p1"]).size).toBe(1);
    expect(marks()).toEqual([]);
  });

  test("unmarked when the transcript comes back", async () => {
    setup();
    await storageTick(log, T0);
    transcript(ctx.claude, A, "-elsewhere");
    await storageTick(log, T0 + DAY);
    expect(marks()).toEqual([]);
    await storageTick(log, T0 + 8 * DAY);
    expect(rowsFor(["a1", "a2"]).size).toBe(2);
  });

  test("a vault copy counts as present", () => {
    setup();
    mkdirSync(vaultDir(), { recursive: true });
    writeFileSync(join(vaultDir(), `${A}.jsonl`), "{}\n");
    expect(presentSessions(log)!.has(A)).toBe(true);
    expect(markOrphans(presentSessions(log), log, T0).marked).toBe(0);
  });

  test("an unreadable projects folder marks nothing", async () => {
    image(A, "a1", blob(1));
    expect(presentSessions(log)).toBeNull(); // no projects folder at all
    expect(markOrphans(null, log, T0)).toEqual({ marked: 0, unmarked: 0, skipped: "the Claude projects folder cannot be read" });
    await storageTick(log, T0);
    await storageTick(log, T0 + 30 * DAY);
    expect(rowsFor(["a1"]).size).toBe(1);
  });

  /** `chats` chats with one image each; all but `present` of them are gone. */
  function chatsWithImages(chats: number, present: number) {
    for (let i = 0; i < chats; i++) {
      if (i < present) transcript(ctx.claude, sid(100 + i));
      image(sid(100 + i), `m${i}`, blob(i + 1));
    }
  }

  test(`from ${ORPHAN_MASS_MIN_CHATS} chats with images, more than half turning orphan at once marks nothing and logs why`, () => {
    chatsWithImages(ORPHAN_MASS_MIN_CHATS, 4);
    logs.length = 0;
    expect(markOrphans(presentSessions(log), log, T0).skipped).toContain(`6 of ${ORPHAN_MASS_MIN_CHATS} chats`);
    expect(marks()).toEqual([]);
    expect(logs.join("\n")).toContain("orphan sweep skipped");
  });

  test(`below ${ORPHAN_MASS_MIN_CHATS} chats with images the share check does not apply: the orphans are marked`, () => {
    chatsWithImages(ORPHAN_MASS_MIN_CHATS - 1, 3);
    expect(markOrphans(presentSessions(log), log, T0)).toEqual({ marked: 6, unmarked: 0, skipped: null });
    expect(marks()).toHaveLength(6);
  });
});

describe("the tick and the owner's clean", () => {
  test("running the tick twice changes nothing more", async () => {
    setup();
    await storageTick(log, T0 + 7 * DAY); // marks
    const first = await storageTick(log, T0 + 14 * DAY);
    expect(first.orphans).toBe(1);
    const again = await storageTick(log, T0 + 14 * DAY);
    expect(again).toEqual({ trash: 0, deleted: 0, orphans: 0, thumbs: 0 });
  });

  /** A chat (session `s`) deleted `days` ago: its transcript in the chat trash and its one image in trashed_rows. */
  function trashedChat(s: string, days: number, n: number) {
    const img = blob(n);
    image(s, `msg-${n}`, img);
    const batch = `20260101T000000000Z-c0ffee${String(n).padStart(2, "0")}`; // test-only chat trash batch
    const dir = join(trashRoot(), batch);
    mkdirSync(join(dir, "files", "-proj"), { recursive: true });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ v: 1, at: new Date(T0 - days * DAY).toISOString(), sessions: [s], moved: [`-proj/${s}.jsonl`] }));
    writeFileSync(join(dir, "files", "-proj", `${s}.jsonl`), "{}\n");
    trashAttachments([s], batch);
    return { img, batch, file: join(dir, "files", "-proj", `${s}.jsonl`) };
  }

  test("Empty trash and Delete older than (even 0 days) leave trashed chats' transcripts and images in place", async () => {
    transcript(ctx.claude, P);
    const old = trashedChat(A, 31, 9);
    const young = trashedChat(sid(8), 29, 10);
    expect(cleanPlan({ olderThanDays: 0, scope: "trash" }, T0)).toMatchObject({ count: 0, heldByTrashedChats: { files: 2 } });
    await runClean({ olderThanDays: 0, scope: "trash" }, { now: T0, log }); // Empty trash
    await runClean({ olderThanDays: 0, scope: "all" }, { now: T0, log }); // Delete older than, at its shortest
    for (const c of [old, young]) expect([existsSync(c.file), existsSync(blobPath(c.img.sha))]).toEqual([true, true]);
    expect(restoreAttachments(old.batch)).toBe(1);
  });

  test("the tick purges a chat batch past 30 days with its images, and keeps a 29-day one", async () => {
    transcript(ctx.claude, P);
    const old = trashedChat(A, 31, 9);
    const young = trashedChat(sid(8), 29, 10);
    const r = await storageTick(log, T0);
    expect(r.trash).toBe(1);
    expect([existsSync(old.file), existsSync(blobPath(old.img.sha))]).toEqual([false, false]);
    expect([existsSync(young.file), existsSync(blobPath(young.img.sha))]).toEqual([true, true]);
    expect(restoreAttachments(young.batch)).toBe(1);
  });

  test("with 0 days an orphan still waits 7 days from its mark, and the preview is exactly what the clean removes", async () => {
    const { gone } = setup();
    const recent = blob(20);
    image(sid(9), "r1", recent); // gone too, but first marked only 3 days ago
    await storageTick(log, T0 - 8 * DAY); // marks A's rows
    attachmentsDb().query("UPDATE attachment_orphans SET since = ? WHERE uuid = 'r1'").run(T0 - 3 * DAY);
    const o = { olderThanDays: 0, scope: "all" as const };
    const p = cleanPlan(o, T0);
    expect(p.items.map((e) => e.sha)).toEqual([gone.sha]);
    const r = await runClean(o, { now: T0, log });
    expect(r).toEqual({ removed: { files: p.count, bytes: p.bytes }, keptReferenced: p.keptReferenced });
    expect(existsSync(blobPath(recent.sha))).toBe(true);
    expect(rowsFor(["r1"]).size).toBe(1);
  });

  test("an image a trashed chat also shows is never an orphan, so restoring that chat keeps it", async () => {
    transcript(ctx.claude, P);
    const both = blob(30);
    image(A, "m", both); // A is gone; P shows the same message
    linkRowsTo(["m"], P);
    trashAttachments([P], "chat-p");
    await storageTick(log, T0);
    await storageTick(log, T0 + 8 * DAY);
    expect(marks()).toEqual([]);
    expect(rowsFor(["m"]).size).toBe(1);
    restoreAttachments("chat-p");
    expect(existsSync(blobPath(both.sha))).toBe(true);
    expect(rowsFor(["m"]).get("m")).toHaveLength(1);
  });

  test("a dry run lists deleted, orphaned and unreferenced files with reasons, and changes nothing", async () => {
    const { gone } = setup();
    await storageTick(log, T0 - 10 * DAY); // marks A's rows ten days back
    deleteImages([{ uuid: "q1", idx: 0 }], { now: T0 - 2 * DAY });
    const loose = Buffer.from("loose"); // test-only unreferenced file, two days old
    putBlob(sha256Of(loose), loose);
    utimesSync(blobPath(sha256Of(loose)), new Date(T0 - 2 * DAY), new Date(T0 - 2 * DAY));
    const p = cleanPlan({ olderThanDays: 1, scope: "all" }, T0);
    expect(p.items[0]).toMatchObject({ sha: gone.sha, reason: "orphan", since: T0 - 10 * DAY }); // oldest first
    expect(p.items.map((e) => e.reason).sort()).toEqual(["deleted", "orphan", "unreferenced"]);
    expect(p).toMatchObject({ count: 3, more: false, keptReferenced: 1 }); // the shared file A also showed stays
    expect(cleanPlan({ olderThanDays: 1, scope: "trash" }, T0).items.map((e) => e.reason)).toEqual(["deleted"]);
    expect(cleanPlan({ olderThanDays: 3, scope: "all" }, T0).items.map((e) => e.reason)).toEqual(["orphan"]);
    expect(rowsFor(["a1", "a2"]).size).toBe(2);
    expect(existsSync(blobPath(gone.sha))).toBe(true);
  });

  test("a clean removes what the preview listed and never a file a live row names", async () => {
    const { gone, shared } = setup();
    await storageTick(log, T0 - 10 * DAY);
    deleteImages([{ uuid: "q1", idx: 0 }], { now: T0 - 2 * DAY });
    const p = cleanPlan({ olderThanDays: 1, scope: "all" }, T0);
    const r = await runClean({ olderThanDays: 1, scope: "all" }, { now: T0, log });
    expect(r).toEqual({ removed: { files: p.count, bytes: p.bytes }, keptReferenced: p.keptReferenced });
    expect(existsSync(blobPath(gone.sha))).toBe(false);
    expect(existsSync(blobPath(shared.sha))).toBe(true);
    expect(rowsFor(["p1"]).size).toBe(1);
    expect((await runClean({ olderThanDays: 0, scope: "all" }, { now: T0, log })).removed).toEqual({ files: 0, bytes: 0 });
    expect(existsSync(blobPath(shared.sha))).toBe(true);
  });

  test("a clean while another holds the lock is refused as locked; the tick skips", async () => {
    let release = () => {};
    const held = withFileLock(storageLockPath(), () => new Promise<void>((r) => { release = r; }));
    await Bun.sleep(20);
    const err = await runClean({ olderThanDays: 0, scope: "all" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("locked");
    expect((await storageTick(log)).skipped).toBe("a storage clean is running");
    release();
    await held;
  });

  test("bad options are refused", () => {
    expect(() => cleanPlan({ olderThanDays: -1, scope: "all" })).toThrow("olderThanDays");
    expect(() => cleanPlan({ olderThanDays: 3651, scope: "all" })).toThrow("olderThanDays");
    expect(() => cleanPlan({ olderThanDays: 1, scope: "x" as "all" })).toThrow("scope");
  });
});
