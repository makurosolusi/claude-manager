import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sweepUploads, uploadsDir } from "../src/host/chat.attachments.ts";
import { createIdea, deleteIdea, IdeaConflict, ideasDbPath, listIdeas, picturePath, picturesDir, purgeIdeas, updateIdea, type NewPicture } from "../src/ideas/ideas.store.ts";
import { IDEA_TEXT_MAX } from "../src/ideas/ideas.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const DAY = 24 * 60 * 60 * 1000;
const picture = (sha: string): NewPicture => ({ sha: sha.repeat(64), mime: "image/png", name: "a.png", content: new Uint8Array([1, 2, 3]) });
const add = (id: string, text = id, project = "/p", pictures: NewPicture[] = []) => createIdea({ id, project, text, pictures });
const open = (project = "/p") => listIdeas(project).open.map((i) => i.id);
const old = (path: string) => utimesSync(path, new Date(Date.now() - 2 * DAY), new Date(Date.now() - 2 * DAY));
const conflict = (fn: () => unknown): IdeaConflict => {
  try {
    fn();
  } catch (err) {
    if (err instanceof IdeaConflict) return err;
    throw err;
  }
  throw new Error("expected a conflict");
};

describe("ideas store", () => {
  test("the database is the owner's file only", () => {
    add("idea-one");
    expect(statSync(ideasDbPath()).mode & 0o777).toBe(0o600);
  });

  test("the same create again changes nothing; other content under the same id is a conflict", () => {
    expect(add("idea-one", "first").created).toBe(true);
    expect(add("idea-one", "first").created).toBe(false);
    expect(conflict(() => add("idea-one", "changed")).idea.text).toBe("first");
    deleteIdea("idea-one");
    conflict(() => add("idea-one", "first"));
    expect(listIdeas("/p").deleted.map((i) => i.text)).toEqual(["first"]);
  });

  test("new ideas go last and `after` reorders them", () => {
    for (const id of ["idea-aaa", "idea-bbb", "idea-ccc"]) add(id);
    expect(open()).toEqual(["idea-aaa", "idea-bbb", "idea-ccc"]);
    updateIdea("idea-ccc", { after: null });
    updateIdea("idea-aaa", { after: "idea-bbb" });
    expect(open()).toEqual(["idea-ccc", "idea-bbb", "idea-aaa"]);
    expect(() => updateIdea("idea-aaa", { after: "idea-nowhere" })).toThrow("no idea");
  });

  test("a stale rev is a conflict and nothing of that change is applied", () => {
    add("idea-one", "v1");
    expect(updateIdea("idea-one", { text: "v2", rev: 1 }).rev).toBe(2);
    const err = conflict(() => updateIdea("idea-one", { text: "mine", rev: 1, discussed: true }));
    expect(err.idea.text).toBe("v2");
    expect(listIdeas("/p").open[0]).toMatchObject({ text: "v2", discussedAt: null });
    conflict(() => updateIdea("idea-one", { text: "no rev" }));
  });

  test("text over the limit and an empty idea are refused, never cut", () => {
    expect(() => add("idea-big", "x".repeat(IDEA_TEXT_MAX + 1))).toThrow("at most");
    expect(() => add("idea-empty", "  ")).toThrow("needs text");
    expect(open()).toEqual([]);
  });

  test("move, discussed and back", () => {
    add("idea-one");
    add("idea-two", "two", "/q");
    updateIdea("idea-one", { project: "/q" });
    expect(open()).toEqual([]);
    expect(open("/q")).toEqual(["idea-two", "idea-one"]);
    expect(updateIdea("idea-one", { discussed: true, sentUuid: "uuid-123" }).sentUuid).toBe("uuid-123");
    expect(listIdeas("/q").discussed.map((i) => i.id)).toEqual(["idea-one"]);
    expect(updateIdea("idea-one", { discussed: false })).toMatchObject({ discussedAt: null, sentUuid: null });
  });

  test("deleted ideas are purged after 30 days, with their pictures", () => {
    add("idea-old", "old", "/p", [picture("a")]);
    add("idea-new", "new", "/p", [picture("b")]);
    const now = Date.now();
    deleteIdea("idea-old", now - 31 * DAY);
    deleteIdea("idea-new", now - 29 * DAY);
    old(picturePath("a".repeat(64)));
    old(picturePath("b".repeat(64)));
    purgeIdeas(now);
    expect(listIdeas("/p").deleted.map((i) => i.id)).toEqual(["idea-new"]);
    expect([existsSync(picturePath("a".repeat(64))), existsSync(picturePath("b".repeat(64)))]).toEqual([false, true]);
    expect(updateIdea("idea-new", { restore: true }).deletedAt).toBeNull();
  });

  test("a file no row names stays for a day", () => {
    add("idea-one", "x", "/p", [picture("a")]);
    const young = join(picturesDir(), "young");
    const stale = join(picturesDir(), "stale");
    writeFileSync(young, "1");
    writeFileSync(stale, "1");
    old(stale);
    purgeIdeas();
    expect([existsSync(young), existsSync(stale)]).toEqual([true, false]);
  });

  test("a picture survives an upload sweep", () => {
    mkdirSync(uploadsDir(), { recursive: true });
    const staged = join(uploadsDir(), crypto.randomUUID());
    writeFileSync(staged, "x");
    old(staged);
    add("idea-one", "x", "/p", [picture("a")]);
    old(picturePath("a".repeat(64)));
    expect(sweepUploads(() => {})).toBe(1);
    purgeIdeas();
    expect(existsSync(picturePath("a".repeat(64)))).toBe(true);
    expect(listIdeas("/p").open[0]!.pictures).toMatchObject([{ name: "a.png", bytes: 3 }]);
  });
});
