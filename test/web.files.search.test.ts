import { describe, expect, test } from "bun:test";
import { matchRank, mergeHits, parentsOf, splitMatch, type SearchHit } from "../src/web/lib/workspace.files.search.ts";

// The Files filter's page-side rules (T-870): ranking, merging local and server hits, the marked part, the folders to open.

const f = (path: string): SearchHit => ({ path, kind: "file" });

describe("matchRank", () => {
  test("exact name, name start, name part, folder part, none", () => {
    expect(matchRank("a/Readme.md", "readme.md")).toBe(0);
    expect(matchRank("a/readme.md", "read")).toBe(1);
    expect(matchRank("a/my-readme.md", "read")).toBe(2);
    expect(matchRank("readme/a.md", "read")).toBe(3);
    expect(matchRank("a/b.md", "read")).toBe(-1);
    expect(matchRank("a/b.md", "  ")).toBe(-1);
  });
});

describe("mergeHits", () => {
  test("local first on a tie, no path twice, best match first, non-matches dropped", () => {
    const merged = mergeHits([f("src/app.ts")], [f("uploads/app.ts"), f("src/app.ts"), f("deep/x/app.test.ts"), f("zzz/other.ts")], "app");
    expect(merged.map((h) => h.path)).toEqual(["src/app.ts", "uploads/app.ts", "deep/x/app.test.ts"]);
  });

  test("an exact server name beats a partial local one", () => {
    expect(mergeHits([f("src/my-notes.md")], [f("docs/notes")], "notes").map((h) => h.path)).toEqual(["docs/notes", "src/my-notes.md"]);
  });
});

describe("splitMatch and parentsOf", () => {
  test("the first match keeps the original case; no match leaves the path whole", () => {
    expect(splitMatch("uploads/Report.pdf", "report")).toEqual({ before: "uploads/", match: "Report", after: ".pdf" });
    expect(splitMatch("a/b", "zz")).toEqual({ before: "a/b", match: "", after: "" });
  });

  test("folders above a result, outermost first", () => {
    expect(parentsOf("a/b/c.ts")).toEqual(["a", "a/b"]);
    expect(parentsOf("c.ts")).toEqual([]);
  });
});
