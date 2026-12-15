import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { deleteImages, purgeDeletedBefore, restoreDeleted, tombstonesFor } from "../src/attachments/attachments.delete.ts";
import { resolvePage } from "../src/attachments/attachments.resolve.ts";
import { attachmentsDb, blobPath, linkRows, rowsFor } from "../src/attachments/attachments.store.ts";
import { purgeAttachments, restoreAttachments, trashAttachments } from "../src/attachments/attachments.trash.ts";
import { MISSING, type AttachmentRef } from "../src/attachments/attachments.types.ts";
import type { TranscriptPage } from "../src/managers/transcript.read.ts";
import { blob, DAY, image, sid } from "./attachments.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const A = sid(1);
const B = sid(2);
const T0 = Date.UTC(2026, 0, 1); // test-only clock

/** Message m1 shows two images (index 0 shared with m2); m1 is linked to chats A and B. */
function setup() {
  const shared = blob(1);
  const own = blob(2);
  image(A, "m1", shared, 0);
  image(A, "m1", own, 1);
  image(A, "m2", shared, 0);
  linkRows(["m1"], B);
  return { shared, own };
}

/** A history page whose user message m1 carries the transcript's copies of both images. */
const page = (): TranscriptPage => ({
  items: [{ role: "user", id: "m1", text: "hi", images: [{ key: "t.copy0", mime: "image/png" }, { key: "t.copy1", mime: "image/png" }] } as unknown as TranscriptPage["items"][number]],
  before: null, skipped: 0,
});
const imagesOf = (p: TranscriptPage): AttachmentRef[] => p.items[0]!.images ?? [];

describe("deleting single images", () => {
  test("a dry run says what it would do and changes nothing", () => {
    const { own } = setup();
    const r = deleteImages([{ uuid: "m1", idx: 1 }], { dryRun: true, now: T0 });
    expect(r).toEqual({ batch: null, deleted: 1, freesBytes: own.bytes.byteLength, otherChats: 1 });
    expect(rowsFor(["m1"]).get("m1")).toHaveLength(2);
    expect(tombstonesFor(["m1"]).size).toBe(0);
  });

  test("a shared file frees nothing; an unknown image deletes nothing", () => {
    setup();
    expect(deleteImages([{ uuid: "m1", idx: 0 }], { dryRun: true }).freesBytes).toBe(0);
    expect(deleteImages([{ uuid: "nope", idx: 0 }])).toEqual({ batch: null, deleted: 0, freesBytes: 0, otherChats: 0 });
    expect(() => deleteImages([])).toThrow("1 to 100");
  });

  test("history shows the deleted placeholder, not the transcript copy, and Undo brings the image back", () => {
    const { own } = setup();
    const { batch } = deleteImages([{ uuid: "m1", idx: 1 }], { now: T0 });
    expect(batch).toMatch(/^\d{8}T\d{9}Z-img-[0-9a-f]{8}$/);
    const shown = imagesOf(resolvePage(page(), A));
    expect(shown).toHaveLength(2);
    expect(shown[0]!.key).toBe(rowsFor(["m1"]).get("m1")![0]!.sha); // index 0 is still the stored image
    // The key stays, so the page can show the image again after Restore without a reload.
    expect(shown[1]).toEqual({ key: own.sha, mime: "image/png", size: own.bytes.byteLength, name: "m1-1.png", missing: MISSING.deleted, deleted: { batch: batch!, until: T0 + 30 * DAY }, idx: 1 });
    expect(restoreDeleted(batch!)).toBe(1);
    expect(imagesOf(resolvePage(page(), A))[1]!.key).toBe(own.sha);
    expect(() => restoreDeleted(batch!)).toThrow("no deleted images");
  });

  test("a gap in the stored indexes keeps each image at its own place", () => {
    setup();
    deleteImages([{ uuid: "m1", idx: 0 }], { now: T0 });
    const shown = imagesOf(resolvePage(page(), A));
    expect(shown.map((i) => i.missing ?? i.key)).toEqual([MISSING.deleted, rowsFor(["m1"]).get("m1")![0]!.sha]);
    // With no transcript copy, only index 1 is left at position 0: it still carries its index for Delete.
    const bare: TranscriptPage = { ...page(), items: [{ ...page().items[0]!, images: [] }] };
    attachmentsDb().query("DELETE FROM deleted_attachments").run();
    expect(imagesOf(resolvePage(bare, A)).map((i) => i.idx)).toEqual([1]);
  });

  test("after 30 days the file goes only when no other row names it, and the placeholder stays without Restore", () => {
    const { shared, own } = setup();
    const { batch } = deleteImages([{ uuid: "m1", idx: 0 }, { uuid: "m1", idx: 1 }], { now: T0 });
    expect(purgeDeletedBefore(T0 - 1)).toEqual({ files: 0, bytes: 0 }); // not due yet
    expect(purgeDeletedBefore(T0 + 30 * DAY, T0 + 30 * DAY)).toEqual({ files: 1, bytes: own.bytes.byteLength });
    expect(existsSync(blobPath(own.sha))).toBe(false);
    expect(existsSync(blobPath(shared.sha))).toBe(true); // m2 still shows it
    expect(imagesOf(resolvePage(page(), A)).map((i) => [i.key, i.missing, i.deleted])).toEqual([[undefined, MISSING.deleted, undefined], [undefined, MISSING.deleted, undefined]]);
    expect(() => restoreDeleted(batch!)).toThrow("no deleted images");
    expect(purgeDeletedBefore(T0 + 60 * DAY)).toEqual({ files: 0, bytes: 0 }); // idempotent
  });

  test("a chat's Delete and Undo leave a deleted image deleted, and its purge keeps the image batch", () => {
    const { own } = setup();
    const { batch } = deleteImages([{ uuid: "m1", idx: 1 }], { now: T0 });
    trashAttachments([A, B], "chat-batch");
    restoreAttachments("chat-batch");
    expect(rowsFor(["m1"]).get("m1")!.map((r) => r.idx)).toEqual([0]);
    trashAttachments([A, B], "chat-batch-2");
    purgeAttachments("chat-batch-2");
    expect(existsSync(blobPath(own.sha))).toBe(true); // the image batch can still be restored
    expect(restoreDeleted(batch!)).toBe(1);
  });
});
