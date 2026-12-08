import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listLogFiles, RACY_MS } from "../src/ingest/ingest.scanner.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Folder mtimes are set by hand: a coarse filesystem clock (NTFS, ext4) can give the same mtime to two changes made in one tick.
const MTIME_S = 1_700_000_000; // test-only
const MTIME_MS = MTIME_S * 1000;
function project() {
  root = mkdtempSync(join(tmpdir(), "scanner-"));
  const dir = join(root, "-proj");
  mkdirSync(dir);
  writeFileSync(join(dir, "bbbb.jsonl"), "{}\n");
  utimesSync(dir, MTIME_S, MTIME_S);
  utimesSync(root, MTIME_S, MTIME_S);
  return dir;
}
const names = async (now: number) => (await listLogFiles(root, now)).map((f) => f.sessionId).sort();

test("a folder changed within the timestamp tick of a listing is listed again, so a restore into it is seen at once", async () => {
  const dir = project();
  expect(await names(MTIME_MS + RACY_MS / 2)).toEqual(["bbbb"]); // listed while the folder's mtime is still "now"
  writeFileSync(join(dir, "aaaa.jsonl"), "{}\n"); // the restore: a new entry...
  utimesSync(dir, MTIME_S, MTIME_S); // ...under the very same mtime
  expect(await names(MTIME_MS + RACY_MS / 2 + 1)).toEqual(["aaaa", "bbbb"]);
});

test("a folder untouched for longer than the tick keeps its cached listing", async () => {
  const dir = project();
  expect(await names(MTIME_MS + RACY_MS + 1)).toEqual(["bbbb"]);
  writeFileSync(join(dir, "aaaa.jsonl"), "{}\n");
  utimesSync(dir, MTIME_S, MTIME_S);
  expect(await names(MTIME_MS + RACY_MS + 2)).toEqual(["bbbb"]); // reused: the 60 s backstop finds it later
});
