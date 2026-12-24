import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryIndex } from "../src/memory/memory.index.ts";
import type { KnownFile, MemoryQuery, Piece } from "../src/memory/memory.types.ts";

let dir = "";
let path = "";
const opened: MemoryIndex[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-memory-"));
  path = join(dir, "memory.db");
});
afterEach(() => {
  for (const index of opened.splice(0)) index.close();
  rmSync(dir, { recursive: true, force: true });
});

const writer = (log?: (line: string) => void): MemoryIndex => {
  const index = MemoryIndex.open(path, log)!;
  opened.push(index);
  return index;
};
const piece = (title: string, text: string, at = 1): Piece => ({ title, text, at, cwd: null, state: null, hash: `${title}:${text}` });
const file = (project: string, name: string): KnownFile => ({ project, path: name, mtime: 10, size: 20, hash: "h" });
const find = (index: MemoryIndex, words: string[], over: Partial<MemoryQuery> = {}) =>
  index.find({ words, projects: ["a"], sources: ["document", "task"], limit: 10, ...over });
/** Rows of the full-text table itself holding the word, whatever `items` says. */
const indexed = (word: string): number => {
  const db = new Database(path);
  try {
    return db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM items_fts WHERE items_fts MATCH ?").get(`"${word}"`)!.n;
  } finally {
    db.close();
  }
};

describe("open", () => {
  test("a corrupt file is rebuilt by the writer and left alone by a reader", () => {
    writeFileSync(path, "not a database ".repeat(500));
    expect(MemoryIndex.openExisting(path)).toBeNull();
    expect(readFileSync(path, "utf8").startsWith("not a database")).toBe(true);
    const lines: string[] = [];
    const index = writer((line) => lines.push(line));
    expect(index.count()).toBe(0);
    expect(lines).toHaveLength(1);
  });

  test("another version is not read, and is rebuilt by the writer", () => {
    const first = writer();
    first.replaceTask("a", "T-1", [piece("old", "words")]);
    first.close();
    opened.length = 0;
    const db = new Database(path);
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(MemoryIndex.openExisting(path)).toBeNull();
    expect(writer().count()).toBe(0);
  });

  test("a missing file is not created by a reader", () => {
    expect(MemoryIndex.openExisting(path)).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  test("a reader finds what the writer put in and cannot write", () => {
    writer().replaceTask("a", "T-1", [piece("Plan", "the budget")]);
    const reader = MemoryIndex.openExisting(path)!;
    opened.push(reader);
    expect(find(reader, ["budget"]).map((f) => f.ref)).toEqual(["T-1"]);
    expect(() => reader.replaceTask("a", "T-2", [piece("x", "y")])).toThrow("replace task T-2 of a");
  });

  test("only the owner can read the files", () => {
    writer().replaceTask("a", "T-1", [piece("x", "y")]);
    for (const f of [path, `${path}-wal`]) expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});

test("two writers: a busy one says so and succeeds next time", () => {
  const one = writer();
  const two = writer();
  const holder = new Database(path);
  holder.run("BEGIN IMMEDIATE");
  expect(one.replaceTask("a", "T-1", [piece("first", "alpha")])).toBe(false);
  expect(two.removeProject("a")).toBe(false);
  holder.run("COMMIT");
  holder.close();
  expect(one.replaceTask("a", "T-1", [piece("first", "alpha")])).toBe(true);
  expect(two.replaceTask("a", "T-1", [piece("first", "alpha")])).toBe(true);
  expect(one.count()).toBe(1);
});

describe("writes", () => {
  test("replacing a file leaves none of the old pieces, in the full-text table either", () => {
    const index = writer();
    index.replaceFile(file("a", "docs/x.md"), [piece("One", "zebra"), piece("Two", "zebra")]);
    index.replaceTask("a", "docs/x.md", [piece("Same ref, a task", "walrus")]);
    index.replaceFile({ ...file("a", "docs/x.md"), mtime: 11 }, [piece("Three", "giraffe")]);
    expect(indexed("zebra")).toBe(0);
    expect(indexed("giraffe")).toBe(1);
    expect(indexed("walrus")).toBe(1);
    expect(index.files("a")).toEqual([{ ...file("a", "docs/x.md"), mtime: 11 }]);
    expect(index.count("a")).toBe(2);
  });

  test("forgetting a file and a task", () => {
    const index = writer();
    index.replaceFile(file("a", "docs/x.md"), [piece("One", "zebra")]);
    index.replaceTask("a", "T-1", [piece("Two", "walrus")]);
    index.forgetFile("a", "docs/x.md");
    index.replaceTask("a", "T-1", []);
    expect(index.count()).toBe(0);
    expect(index.files("a")).toEqual([]);
    expect(indexed("zebra") + indexed("walrus")).toBe(0);
  });

  test("removeProject takes only that project, out of the file too", () => {
    const index = writer();
    index.replaceFile(file("a", "docs/x.md"), [piece("One", "quokkasecret")]);
    index.replaceFile(file("b", "docs/x.md"), [piece("One", "kept")]);
    expect(index.removeProject("a")).toBe(true);
    expect([index.count("a"), index.count("b")]).toEqual([0, 1]);
    expect([index.files("a").length, index.files("b").length]).toEqual([0, 1]);
    index.close();
    opened.length = 0;
    expect(readFileSync(path).includes("quokkasecret")).toBe(false);
  });
});

test("a removed project's words leave the WAL file while the index is open", () => {
  const index = writer();
  index.replaceTask("a", "T-1", [piece("One", "quokkasecret")]);
  expect(readFileSync(`${path}-wal`).includes("quokkasecret")).toBe(true);
  expect(index.removeProject("a")).toBe(true);
  expect(readFileSync(`${path}-wal`).includes("quokkasecret")).toBe(false);
  expect(readFileSync(path).includes("quokkasecret")).toBe(false);
});

test("taskRefs names each held task of one project once, never a document", () => {
  const index = writer();
  index.replaceTask("a", "T-1", [piece("x", "one"), piece("x", "two")]);
  index.replaceTask("b", "T-2", [piece("x", "one")]);
  index.replaceFile(file("a", "docs/x.md"), [piece("x", "one")]);
  expect(index.taskRefs("a")).toEqual(["T-1"]);
});

describe("find", () => {
  test("no project or source allowed finds nothing", () => {
    const index = writer();
    index.replaceTask("a", "T-1", [piece("Budget", "budget")]);
    expect(find(index, ["budget"], { projects: [] })).toEqual([]);
    expect(find(index, ["budget"], { sources: [] })).toEqual([]);
    expect(find(index, ["budget"], { limit: -1 })).toEqual([]);
  });

  test("a project never sees another's rows, and sources are kept apart", () => {
    const index = writer();
    index.replaceTask("a", "T-1", [piece("Budget", "of a")]);
    index.replaceTask("b", "T-2", [piece("Budget", "of b")]);
    index.replaceFile(file("a", "docs/x.md"), [piece("Budget", "written")]);
    expect(find(index, ["budget"]).map((f) => f.project)).toEqual(["a", "a"]);
    expect(find(index, ["budget"], { projects: ["b"] }).map((f) => f.ref)).toEqual(["T-2"]);
    expect(find(index, ["budget"], { sources: ["document"] }).map((f) => f.ref)).toEqual(["docs/x.md"]);
  });

  test("title first, every word, word starts, no accents", () => {
    const index = writer();
    index.replaceTask("a", "T-1", [piece("Notes", "the laporan is late", 9)]);
    index.replaceTask("a", "T-2", [piece("Laporan", "of the month")]);
    index.replaceTask("a", "T-3", [piece("Café", "laporannya sudah dikirim")]);
    const hits = find(index, ["laporan"]);
    expect(hits[0]!.ref).toBe("T-2"); // the title outweighs a newer piece's text
    expect(hits.map((f) => f.rank)).toEqual([1, 2, 3]);
    expect(hits.map((f) => f.ref).sort()).toEqual(["T-1", "T-2", "T-3"]); // "laporannya" is hit by its start
    expect(find(index, ["cafe", "kirim"])).toEqual([]);
    expect(find(index, ["cafe", "dikirim"]).map((f) => f.ref)).toEqual(["T-3"]);
    expect(find(index, ["CAFÉ".normalize("NFD")]).map((f) => f.ref)).toEqual(["T-3"]);
    expect(find(index, ["laporan"], { limit: 1 })).toHaveLength(1);
  });

  test("odd query text neither breaks nor adds search syntax", () => {
    const index = writer();
    index.replaceTask("a", "T-1", [piece("Alpha", "beta near gamma")]);
    for (const q of ["", " ", '"', '""', "*", "-", "()", "?!.,:", "^", "x"]) expect(find(index, [q])).toEqual([]);
    expect(find(index, [])).toEqual([]);
    for (const q of ['alpha"', "-alpha", "alpha*", "title:alpha", '"alpha', "(alpha"]) expect(find(index, [q]).length).toBeLessThanOrEqual(1);
    expect(find(index, ["NEAR(alpha beta)"]).map((f) => f.ref)).toEqual(["T-1"]);
    expect(find(index, ["alpha OR missing"])).toEqual([]);
    expect(find(index, ["alpha NOT beta"])).toEqual([]);
    expect(find(index, [Array.from({ length: 5000 }, () => "alpha").join(" ")])).toHaveLength(1);
  });
});
