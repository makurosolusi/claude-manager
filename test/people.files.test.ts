import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newFileId, newFileKey } from "../src/people/people.crypto.ts";
import { openPeopleDb, peopleDbPath, peopleDir } from "../src/people/people.db.ts";
import {
  applyCancel, chunkSent, fileRow, filesDir, headOf, missingOf, movingFiles, nextChunk, noteHave, openFile, receiveChunk, resendUnconfirmed, resumeFiles, stageFile, unconfirmed,
} from "../src/people/people.files.ts";
import { sweepFiles } from "../src/people/people.prune.ts";
import { chatPage, storeIncoming } from "../src/people/people.store.ts";
import { FILE_KEEP_FREE_BYTES, FILE_MAX_BYTES } from "../src/people/people.types.ts";
import { FILE_SIZE, sendFile } from "./people.files.helpers.ts";
import { a, b, codeOf, id, msg, plenty, T, tempDir, THIRD, useTwoDevices } from "./people.helpers.ts";

useTwoDevices();

describe("the folder", () => {
  test("folders 0700, database and files 0600, no WAL, deleted content is zeroed", () => {
    const f = stageFile(a.db, "x.txt", new Uint8Array(5), T, a.dir, plenty);
    const mode = (p: string) => statSync(p).mode & 0o777;
    expect([peopleDir(a.dir), filesDir(a.dir), peopleDbPath(a.dir), join(filesDir(a.dir), f.id)].map(mode)).toEqual([0o700, 0o700, 0o600, 0o600]);
    expect(a.db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
    expect(a.db.query("PRAGMA secure_delete").get()).toEqual({ secure_delete: 1 });
    expect(readdirSync(peopleDir(a.dir)).sort()).toEqual(["chat.db", "files"]);
  });

  test("a symlink is refused as folder, database, files folder or file", () => {
    const outside = tempDir();
    const [d1, d2] = [tempDir(), tempDir()];
    symlinkSync(outside, peopleDir(d1));
    expect(() => openPeopleDb(d1)).toThrow("symlink");
    mkdirSync(peopleDir(d2));
    symlinkSync(join(outside, "db"), peopleDbPath(d2));
    expect(() => openPeopleDb(d2)).toThrow("symlink");
    symlinkSync(outside, filesDir(a.dir));
    expect(() => stageFile(a.db, "x", new Uint8Array(5), T, a.dir, plenty)).toThrow("symlink");
    expect(() => sweepFiles(a.db, a.dir)).toThrow("symlink");
    // a link in place of a received file: nothing is written or read through it
    const file = { id: newFileId(), name: "n", size: 4, sha256: "0".repeat(64), key: newFileKey(), chunks: 1 };
    storeIncoming(b.db, id(a), { id: "message-1", opk: 0, content: msg("", { file }) }, T, { dir: b.dir, free: plenty });
    const r = movingFiles(b.db, id(a), false)[0]!;
    mkdirSync(filesDir(b.dir));
    writeFileSync(join(outside, "target"), "keep");
    symlinkSync(join(outside, "target"), join(filesDir(b.dir), r.id));
    expect(() => receiveChunk(b.db, id(a), r.wire, 0, new Uint8Array(4), b.dir)).toThrow("symlink");
    b.db.run("UPDATE files SET state = 'done'");
    expect(() => openFile(b.db, r.id, b.dir)).toThrow("symlink");
    expect(readFileSync(join(outside, "target"), "utf8")).toBe("keep");
    expect(readdirSync(outside)).toEqual(["target"]);
  });
});

describe("receiving", () => {
  test("chunks in any order, some twice, give the same file; then the key is gone", async () => {
    const f = await sendFile();
    expect(f.theirs()).toMatchObject({ state: "moving", name: "report.pdf", size: FILE_SIZE });
    for (const i of [3, 1, 1]) expect(f.put(i)!.state).toBe("moving");
    expect(missingOf(f.theirs())).toEqual([[0, 0], [2, 2]]);
    expect(codeOf(() => openFile(b.db, f.theirs().id, b.dir))).toBe("no-file"); // not complete: not shown
    f.put(0);
    expect(f.put(2)).toMatchObject({ state: "done", key: null });
    const got = openFile(b.db, f.theirs().id, b.dir);
    expect(got.bytes).toEqual(f.bytes);
    expect(got).toMatchObject({ name: "report.pdf", picture: null });
    expect(f.put(2)).toBeNull(); // a late copy
    expect(chatPage(b.db, id(a)).messages[0]!.file).toMatchObject({ state: "done", moved: FILE_SIZE });
  });

  test("goes on after a restart in the middle", async () => {
    const f = await sendFile();
    f.put(0);
    f.put(3);
    b.db.close();
    b.db = openPeopleDb(b.dir);
    expect(resumeFiles(b.db, id(a), b.dir, plenty).map(missingOf)).toEqual([[[1, 2]]]);
    f.put(1);
    expect(f.put(2)!.state).toBe("done");
    expect(openFile(b.db, f.theirs().id, b.dir).bytes).toEqual(f.bytes);
  });

  test("a crash between the bytes and the row, or before the last check, loses and doubles nothing", async () => {
    const f = await sendFile();
    f.put(0);
    b.db.run("CREATE TRIGGER boom BEFORE UPDATE ON files BEGIN SELECT RAISE(ABORT, 'crash'); END");
    expect(() => f.put(1)).toThrow("crash");
    b.db.run("DROP TRIGGER boom");
    expect(missingOf(f.theirs())).toEqual([[1, 3]]); // its bytes are there, but it counts as missing
    for (const i of [1, 2, 3]) f.put(i);
    expect(openFile(b.db, f.theirs().id, b.dir).bytes).toEqual(f.bytes);
    b.db.run("UPDATE files SET state = 'moving'"); // the host died after the last chunk, before the check
    expect(resumeFiles(b.db, id(a), b.dir, plenty)).toEqual([]);
    expect(f.theirs().state).toBe("done");
  });

  test("bytes that disappeared are asked for again", async () => {
    const f = await sendFile();
    f.put(0);
    f.put(1);
    writeFileSync(f.path(), f.chunk(0));
    expect(resumeFiles(b.db, id(a), b.dir, plenty).map(missingOf)).toEqual([[[1, 3]]]);
  });

  test("a wrong hash: the file is removed and shown as broken", async () => {
    const f = await sendFile();
    for (const i of [0, 1, 2]) f.put(i);
    const bad = f.chunk(3);
    bad[5]! ^= 1;
    expect(f.put(3, bad)).toMatchObject({ state: "broken", key: null });
    expect(readdirSync(filesDir(b.dir))).toEqual([]);
    expect(chatPage(b.db, id(a)).messages[0]!.file).toMatchObject({ state: "broken", moved: 0 });
    expect(codeOf(() => openFile(b.db, f.theirs().id, b.dir))).toBe("no-file");
    writeFileSync(f.path(), "x"); // the host died before it could remove it
    expect(sweepFiles(b.db, b.dir)).toBe(1);
  });

  test("a chunk of a wrong size, index, file or contact changes nothing", async () => {
    const f = await sendFile();
    expect(f.put(0, f.chunk(0).slice(1))).toBeNull();
    expect(f.put(3, f.chunk(0))).toBeNull();
    for (const i of [-1, 4, 1.5]) expect(f.put(i, f.chunk(0))).toBeNull();
    expect(receiveChunk(b.db, id(a), newFileId(), 0, f.chunk(0), b.dir)).toBeNull();
    expect(receiveChunk(b.db, THIRD, f.row.wire, 0, f.chunk(0), b.dir)).toBeNull();
    expect(existsSync(filesDir(b.dir))).toBe(false);
  });

  test("a name from outside is only text in the database; the file on disk has an id made here", async () => {
    const f = await sendFile("../../../etc/evil.sh");
    for (const i of [0, 1, 2, 3]) f.put(i);
    expect(readdirSync(filesDir(b.dir))).toEqual([f.theirs().id]);
    expect(f.theirs().id).not.toBe(f.row.wire);
    expect(chatPage(b.db, id(a)).messages[0]!.file).toMatchObject({ name: "evil.sh", program: true, picture: false });
    for (const bad of ["../chat.db", "..", "", `${f.theirs().id}/..`]) expect(codeOf(() => openFile(b.db, bad, b.dir))).toBe("no-file");
  });

  test("a full disk: the file waits until there is space", async () => {
    const f = await sendFile("x.bin", () => FILE_KEEP_FREE_BYTES - 1);
    expect(f.theirs().state).toBe("nospace");
    expect(f.put(0)).toBeNull();
    expect(resumeFiles(b.db, id(a), b.dir, () => FILE_KEEP_FREE_BYTES - 1)).toEqual([]);
    expect(resumeFiles(b.db, id(a), b.dir, plenty).map(missingOf)).toEqual([[[0, 3]]]);
    expect(f.put(0)!.state).toBe("moving");
  });
});

describe("sending", () => {
  test("limits: empty, over 10 MB, under 1 GB free", () => {
    const stage = (n: number, free: number | null = plenty()) => codeOf(() => stageFile(a.db, "x", new Uint8Array(n), T, a.dir, () => free));
    expect([stage(0), stage(FILE_MAX_BYTES + 1), stage(1, FILE_KEEP_FREE_BYTES - 1)]).toEqual(["empty", "too-big", "disk"]);
    expect([stage(FILE_MAX_BYTES), stage(1, FILE_KEEP_FREE_BYTES), stage(1, null)]).toEqual(["ok", "ok", "ok"]);
  });

  test("what to send next, reports in any order, the end", async () => {
    const f = await sendFile();
    const row = () => fileRow(a.db, f.row.id)!;
    for (const i of [0, 1, 2]) chunkSent(a.db, f.row.id, i);
    expect([nextChunk(row()), unconfirmed(row())]).toEqual([3, 3]);
    noteHave(a.db, id(b), f.row.wire, 5, [[1, 1], [3, 3]]); // 2 arrived, so 1 was lost
    expect([nextChunk(row()), unconfirmed(row())]).toEqual([1, 0]);
    chunkSent(a.db, f.row.id, 1);
    noteHave(a.db, id(b), f.row.wire, 4, [[0, 3]]); // an older report comes late
    noteHave(a.db, id(b), f.row.wire, 5, []);
    expect(missingOf(row())).toEqual([[1, 1], [3, 3]]);
    noteHave(a.db, id(b), f.row.wire, 6, [[1, 3]]); // they lost 2 again: it is sent again
    expect(nextChunk(row())).toBe(2);
    noteHave(a.db, id(b), f.row.wire, 7, [[1, 1], [3, 3]]);
    chunkSent(a.db, f.row.id, 1);
    chunkSent(a.db, f.row.id, 3);
    expect(nextChunk(row())).toBeNull();
    resendUnconfirmed(a.db, f.row.id);
    expect(nextChunk(row())).toBe(1);
    expect(noteHave(a.db, id(b), f.row.wire, 8, [])).toMatchObject({ state: "done", key: null });
    expect(headOf(row())).toBeNull();
    expect(openFile(a.db, f.row.id, a.dir).bytes).toEqual(f.bytes); // stays readable here
  });

  test("a cancelled file: partial bytes go, the sender keeps its own", async () => {
    const f = await sendFile();
    f.put(0);
    const path = f.path();
    applyCancel(b.db, id(a), f.row.wire, b.dir);
    applyCancel(a.db, id(b), f.row.wire, a.dir);
    expect([f.theirs().state, existsSync(path), fileRow(a.db, f.row.id)!.state]).toEqual(["cancelled", false, "cancelled"]);
    expect(f.put(1)).toBeNull();
    expect(openFile(a.db, f.row.id, a.dir).bytes.length).toBe(FILE_SIZE);
  });

  test("pictures are known by their content", () => {
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1);
    expect(stageFile(a.db, "x.exe", png, T, a.dir, plenty)).toMatchObject({ picture: true, program: true });
    expect(stageFile(a.db, "x.png", new Uint8Array(9), T, a.dir, plenty)).toMatchObject({ picture: false, program: false });
  });
});
