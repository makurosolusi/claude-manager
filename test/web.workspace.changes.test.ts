import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { ChangesPill } from "../src/web/components/workspace.changes.pill.tsx";
import { groupByReply, pillText, UNTRACKED_REPLY_NOTE, UNTRACKED_SAVE_NOTE, upsertEntry } from "../src/web/lib/workspace.changes.ts";
import { flatten, type DirState } from "../src/web/lib/workspace.tree.ts";
import { mentionToken } from "../src/web/lib/workspace.mention.ts";

// test-only fixture
const file = (path: string, added = 1, removed = 0) => ({ path, status: "modified" as const, added, removed, binary: false });
const entry = (over: Partial<ChangeEntry> = {}): ChangeEntry => ({ id: "u1", kind: "turn", managerId: "m1", turnId: "u1", at: "2026-12-03T10:00:00.000Z", state: "done", files: [file("a.ts", 12, 4)], added: 12, removed: 4, ...over });

describe("pill text", () => {
  test("plural, singular and the real minus sign", () => {
    expect(pillText(entry({ files: [file("a"), file("b"), file("c")], added: 12, removed: 4 }))).toBe("3 files changed +12 −4");
    expect(pillText(entry({ files: [file("a")], added: 1, removed: 0 }))).toBe("1 file changed +1 −0");
  });
  test("nothing changed means no pill", () => {
    expect(pillText(entry({ files: [], added: 0, removed: 0 }))).toBeNull();
  });
  test("renders as a button naming the counts; hidden at 0 files and while open", () => {
    const html = renderToStaticMarkup(createElement(ChangesPill, { entry: entry({ files: [file("a"), file("b"), file("c")] }), onOpen: () => {} }));
    expect(html).toContain("<button");
    expect(html).toContain("3 files changed +12 −4. View changes");
    expect(renderToStaticMarkup(createElement(ChangesPill, { entry: entry({ files: [], added: 0, removed: 0 }), onOpen: () => {} }))).toBe("");
    expect(renderToStaticMarkup(createElement(ChangesPill, { entry: entry({ state: "open" }), onOpen: () => {} }))).toBe("");
    expect(renderToStaticMarkup(createElement(ChangesPill, { entry: undefined, onOpen: () => {} }))).toBe("");
  });
  test("an untracked reply says so instead of a pill", () => {
    const html = renderToStaticMarkup(createElement(ChangesPill, { entry: entry({ state: "untracked", files: [] }), onOpen: () => {} }));
    expect(html.replace("&#x27;", "'")).toContain(UNTRACKED_REPLY_NOTE);
    expect(html).not.toContain("<button");
  });
});

describe("history list", () => {
  test("entries of one reply share a group (turn and its workers), groups keep newest first", () => {
    const list = [entry({ id: "task:t1", kind: "worker", turnId: "u2", at: "2026-12-03T10:03:00Z" }), entry({ id: "u2", turnId: "u2", at: "2026-12-03T10:02:00Z" }), entry({ id: "u1", turnId: "u1", at: "2026-12-03T10:01:00Z" }), entry({ id: "m1", kind: "manual", turnId: null, at: "2026-12-03T10:00:00Z" })];
    const groups = groupByReply(list);
    expect(groups.map((g) => g.key)).toEqual(["u2", "u1", "m1"]);
    expect(groups[0]!.entries.map((e) => e.id)).toEqual(["task:t1", "u2"]);
  });
  test("a changes event replaces the entry with the same id and keeps newest first", () => {
    const open = entry({ id: "u2", state: "open", files: [], at: "2026-12-03T10:02:00Z" });
    const list = upsertEntry([open, entry({ id: "u1", at: "2026-12-03T10:01:00Z" })], entry({ id: "u2", state: "done", at: "2026-12-03T10:02:30Z" }));
    expect(list.map((e) => e.id)).toEqual(["u2", "u1"]);
    expect(list[0]!.state).toBe("done");
    expect(upsertEntry(list, entry({ id: "u3", at: "2026-12-03T10:05:00Z" })).map((e) => e.id)).toEqual(["u3", "u2", "u1"]);
  });
});

describe("copy", () => {
  test("untracked saves say why Undo is missing, in the manager's words", () => {
    expect(UNTRACKED_SAVE_NOTE).toBe("Undo isn't available for this save because Claude's background service is off.");
  });
  test("a mention is @path plus a space", () => {
    expect(mentionToken("src/a.ts")).toBe("@src/a.ts ");
  });
});

describe("tree rows", () => {
  const dirs: Record<string, DirState> = {
    "": { items: [{ name: "src", path: "src", kind: "dir", size: null, mtime: null }, { name: "a.md", path: "a.md", kind: "file", size: 1, mtime: null }], next: "c2", loading: false, error: null },
    src: { items: [], next: null, loading: false, error: null },
  };
  test("a closed folder hides its children; an open empty one says it is empty; more pages add a Show more row", () => {
    expect(flatten(dirs, new Set()).map((r) => (r.type === "item" ? r.item.path : r.kind))).toEqual(["src", "a.md", "more"]);
    expect(flatten(dirs, new Set(["src"])).map((r) => (r.type === "item" ? r.item.path : `${r.kind}@${r.depth}`))).toEqual(["src", "empty@1", "a.md", "more@0"]);
  });
  test("an unloaded folder shows Loading and a failed one its error", () => {
    expect(flatten({ ...dirs, "": { ...dirs[""]!, next: null } }, new Set(["src"])).some((r) => r.type === "status" && r.kind === "empty")).toBe(true);
    expect(flatten({ "": dirs[""]! }, new Set(["src"])).some((r) => r.type === "status" && r.kind === "loading")).toBe(true);
    const failed = flatten({ "": { ...dirs[""]!, next: null, error: "no access" } }, new Set());
    expect(failed.at(-1)).toMatchObject({ type: "status", kind: "error", text: "no access" });
  });
});
