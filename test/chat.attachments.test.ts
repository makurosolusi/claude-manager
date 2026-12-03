import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGE_MAX_BYTES, IMAGES_MAX, imageBlocks, sweepUploads, UPLOAD_TTL_MS } from "../src/host/chat.attachments.ts";
import { sniffImage as sniff } from "../src/workspace.image.ts";
const sniffImage = (b: Uint8Array) => sniff(b)?.mediaType ?? null;

const dir = mkdtempSync(join(tmpdir(), "cm-att-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only: the 1x1 PNG of the real capture
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only
const stage = (n: number, bytes: Uint8Array) => (writeFileSync(join(dir, id(n)), bytes), id(n));

describe("sniffImage", () => {
  test("knows png, jpeg, gif and webp by their first bytes", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a...."))).toBe("image/gif");
    expect(sniffImage(Buffer.from("GIF87a...."))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
  });
});

describe("imageBlocks", () => {
  test("returns base64 blocks with the sniffed type, in order", async () => {
    const blocks = await imageBlocks([stage(1, PNG), stage(2, Buffer.from("GIF89a...."))], dir);
    expect(blocks.map((b) => b.source.media_type)).toEqual(["image/png", "image/gif"]);
    expect(blocks[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } });
  });

  test("refuses a bad id, a missing file, a non-image, an oversize file and too many images", async () => {
    await expect(imageBlocks(["../etc/passwd"], dir)).rejects.toThrow("expected a UUID");
    await expect(imageBlocks([id(99)], dir)).rejects.toThrow("not found");
    await expect(imageBlocks([stage(3, Buffer.from("hello world, not an image"))], dir)).rejects.toThrow("not a png");
    await expect(imageBlocks([stage(4, Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]))], dir)).rejects.toThrow("limit");
    await expect(imageBlocks(Array.from({ length: IMAGES_MAX + 1 }, (_, i) => id(i)), dir)).rejects.toThrow("too many images");
  });
});

describe("sweepUploads", () => {
  test("removes staged uploads older than the TTL and keeps newer ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "uploads-"));
    try {
      const old = join(dir, "old"), fresh = join(dir, "fresh");
      writeFileSync(old, "x");
      writeFileSync(fresh, "x");
      const now = Date.now();
      utimesSync(old, (now - UPLOAD_TTL_MS - 60_000) / 1000, (now - UPLOAD_TTL_MS - 60_000) / 1000);
      expect(sweepUploads(() => {}, now, dir)).toBe(1);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(sweepUploads(() => {}, now, join(dir, "missing"))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
