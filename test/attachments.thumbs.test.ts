import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { blobPath, putBlob, thumbPath } from "../src/attachments/attachments.store.ts";
import { sweepThumbs, thumbFor } from "../src/attachments/attachments.thumbs.ts";
import { THUMB_EDGE_PX } from "../src/attachments/storage.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only 1x1 PNG

/** Stores a `w`×`h` PNG and returns its sha. */
async function stored(w: number, h: number): Promise<string> {
  const bytes = await new Bun.Image(PNG).resize(w, h).png().bytes();
  const sha = sha256Of(bytes);
  putBlob(sha, bytes);
  return sha;
}

describe("thumbnails", () => {
  test("built at most 256 px on the long edge, as webp; a small image is not enlarged", async () => {
    const wide = await stored(600, 300);
    const meta = await new Bun.Image(readFileSync((await thumbFor(wide))!)).metadata();
    expect(meta).toMatchObject({ width: THUMB_EDGE_PX, height: THUMB_EDGE_PX / 2, format: "webp" });
    const small = await stored(40, 20);
    expect(await new Bun.Image(readFileSync((await thumbFor(small))!)).metadata()).toMatchObject({ width: 40, height: 20 });
  });

  test("the second call is served from the cache", async () => {
    const sha = await stored(300, 300);
    const path = (await thumbFor(sha))!;
    writeFileSync(path, "cached"); // test-only marker: a rebuild would overwrite it
    expect(await thumbFor(sha)).toBe(path);
    expect(readFileSync(path, "utf8")).toBe("cached");
  });

  test("bad bytes or a missing image give null and leave no thumbnail", async () => {
    const junk = Buffer.from("not an image at all"); // test-only
    putBlob(sha256Of(junk), junk);
    const logs: string[] = [];
    expect(await thumbFor(sha256Of(junk), (m) => logs.push(m))).toBeNull();
    expect(existsSync(thumbPath(sha256Of(junk)))).toBe(false);
    expect(logs.join("\n")).toContain("no thumbnail");
    expect(await thumbFor("0".repeat(64))).toBeNull();
  });

  test("the sweep drops thumbnails whose image is gone and keeps the rest", async () => {
    const keep = await stored(100, 100);
    const drop = await stored(120, 100);
    await thumbFor(keep);
    await thumbFor(drop);
    writeFileSync(blobPath(drop), ""); // still there: kept
    expect(sweepThumbs(() => {})).toBe(0);
    await Bun.file(blobPath(drop)).delete();
    expect(sweepThumbs(() => {})).toBe(1);
    expect([existsSync(thumbPath(keep)), existsSync(thumbPath(drop))]).toEqual([true, false]);
  });
});
