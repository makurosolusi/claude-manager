import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { trashAttachments } from "../src/attachments/attachments.trash.ts";
import { attachmentUrl, MISSING } from "../src/attachments/attachments.types.ts";
import { makeAttachmentsModule } from "../src/server/attachments.api.ts";
import { blob, image, sid } from "./attachments.fixture.ts";
import { BASE } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const db = new Database(":memory:");

/** The module with a thumbnail builder that records each ask and answers `path`. */
function withThumb(path: string | null) {
  const asked: string[] = [];
  const mod = makeAttachmentsModule(async (sha) => (asked.push(sha), path));
  const get = async (url: string) => (await mod.read(db, new URL(`${BASE}${url}`), new Request(`${BASE}${url}`)))!;
  return { asked, get };
}

test("?size=thumb serves the thumbnail of a live stored image", async () => {
  const b = image(sid(1), "t1", blob(10));
  const small = blob(1).bytes; // test-only: any image bytes stand in for the webp preview
  const path = join(ctx.home, "thumb.png");
  writeFileSync(path, small);
  const { asked, get } = withThumb(path);
  const res = await get(attachmentUrl(b.sha, "thumb"));
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(small));
  expect(asked).toEqual([b.sha]);
});

test("no thumbnail (a codec failure) falls back to the full image", async () => {
  const full = blob(20);
  const b = image(sid(2), "t2", full);
  const { get } = withThumb(null);
  const res = await get(attachmentUrl(b.sha, "thumb"));
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(full.bytes));
});

test("without ?size the full image is served and no thumbnail is built", async () => {
  const full = blob(30);
  const b = image(sid(3), "t3", full);
  const { asked, get } = withThumb("/nowhere");
  expect(new Uint8Array(await (await get(attachmentUrl(b.sha))).arrayBuffer())).toEqual(new Uint8Array(full.bytes));
  expect(asked).toEqual([]);
});

test("a picture the owner deleted is 404 with the reason and its batch, before any thumbnail is built", async () => {
  const b = image(sid(4), "t4", blob(40));
  const { batch } = deleteImages([{ uuid: "t4", idx: 0 }]);
  const { asked, get } = withThumb("/nowhere");
  const res = await get(attachmentUrl(b.sha, "thumb"));
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: MISSING.deleted, reason: "deleted", batch });
  expect(asked).toEqual([]);
});

test("a picture deleted by itself but still held by a deleted chat is served, not kept by the browser", async () => {
  const full = blob(45);
  image(sid(6), "t6", full);
  image(sid(7), "t7", full);
  deleteImages([{ uuid: "t6", idx: 0 }]);
  trashAttachments([sid(7)], "chat-batch");
  const { get } = withThumb(null);
  const res = await get(attachmentUrl(full.sha));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
});

test("an unknown size is 400", async () => {
  const b = image(sid(5), "t5", blob(50));
  const { asked, get } = withThumb("/nowhere");
  expect((await get(`${attachmentUrl(b.sha)}?size=huge`)).status).toBe(400);
  expect(asked).toEqual([]);
});
