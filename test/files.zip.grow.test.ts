import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipEstimate, zipStream, type ZipEntry } from "../src/server/files.zip.ts";

const dir = mkdtempSync(join(tmpdir(), "zip-grow-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const bytes = async (entries: ZipEntry[]) => new Uint8Array(await new Response(zipStream(entries)).arrayBuffer());
const unzipTest = (zip: Uint8Array, name: string) => {
  const path = join(dir, name);
  writeFileSync(path, zip);
  return Bun.spawnSync(["unzip", "-t", path]);
};

describe("a file that changes while it is zipped", () => {
  test("a file that grew is cut at the size it had when listed: valid archive of the first bytes", async () => {
    const file = join(dir, "grow.txt");
    writeFileSync(file, "0123456789");
    const entries: ZipEntry[] = [{ name: "grow.txt", abs: file, size: 10, mtime: new Date() }];
    appendFileSync(file, "-and-more-bytes-appended-later"); // after the listing, before the read
    const zip = await bytes(entries);
    expect(unzipTest(zip, "grow.zip").exitCode).toBe(0);
    const out = Bun.spawnSync(["unzip", "-p", join(dir, "grow.zip")]);
    expect(out.stdout.toString()).toBe("0123456789");
  });

  test("a file that shrank gives the bytes it still has, as a valid archive", async () => {
    const file = join(dir, "shrink.txt");
    writeFileSync(file, "0123456789");
    const entries: ZipEntry[] = [{ name: "shrink.txt", abs: file, size: 10, mtime: new Date() }];
    truncateSync(file, 4);
    const zip = await bytes(entries);
    expect(unzipTest(zip, "shrink.zip").exitCode).toBe(0);
    expect(Bun.spawnSync(["unzip", "-p", join(dir, "shrink.zip")]).stdout.toString()).toBe("0123");
  });

  test("truncation holds across many chunks: a big file that grew is cut exactly at the listed size", async () => {
    const file = join(dir, "big.bin");
    const listed = 300_000;
    writeFileSync(file, Buffer.alloc(listed + 500_000, 7)); // already grown past what the listing saw
    const zip = await bytes([{ name: "big.bin", abs: file, size: listed, mtime: new Date() }]);
    expect(unzipTest(zip, "big.zip").exitCode).toBe(0);
    expect(Bun.spawnSync(["unzip", "-p", join(dir, "big.zip")]).stdout.byteLength).toBe(listed);
  });

  test("the estimate equals the real size when nothing changes", async () => {
    const a = join(dir, "a.txt");
    writeFileSync(a, "hello world");
    const entries: ZipEntry[] = [{ name: "d/", mtime: new Date() }, { name: "d/a.txt", abs: a, size: 11, mtime: new Date() }, { name: "d/é.txt", abs: a, size: 11, mtime: new Date() }];
    expect((await bytes(entries)).byteLength).toBe(zipEstimate(entries));
  });
});
