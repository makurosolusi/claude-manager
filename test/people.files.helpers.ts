import { join } from "node:path";
import { fileOnWire, fileRow, filesDir, readChunk, receiveChunk, stageFile } from "../src/people/people.files.ts";
import { receiveContent } from "../src/people/people.store.ts";
import { CHUNK_BYTES } from "../src/people/people.types.ts";
import { a, b, hello, id, plenty, sealOne, T, write } from "./people.helpers.ts";

/** Four chunks, the last one short. */
export const FILE_SIZE = CHUNK_BYTES * 3 + 1234;

/** A file from `a` to `b`, up to its message being stored at `b`; `put` delivers one chunk. */
export async function sendFile(name = "report.pdf", free: () => number = plenty) {
  await hello(b, a);
  const bytes = Uint8Array.from({ length: FILE_SIZE }, (_, i) => (i * 7 + (i >> 8)) & 255);
  const staged = stageFile(a.db, name, bytes, T, a.dir, plenty);
  const env = await sealOne(write("", { file: staged.id }));
  const got = await receiveContent(b.db, b.me, a.pub, env, T, { dir: b.dir, free });
  if (got !== "new") throw new Error(`the file's message was not stored: ${got}`);
  const row = fileRow(a.db, staged.id)!;
  const chunk = (i: number) => readChunk(row, i, a.dir);
  const put = (i: number, data = chunk(i), disk: () => number = plenty) => receiveChunk(b.db, id(a), row.wire, i, data, b.dir, disk);
  const theirs = () => fileOnWire(b.db, id(a), false, row.wire)!;
  return { bytes, row, msgId: env.id, put, chunk, theirs, path: () => join(filesDir(b.dir), theirs().id) };
}
