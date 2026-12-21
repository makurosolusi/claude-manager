import { describe, expect, test } from "bun:test";
import { FB_MAX, fbInsert, fbQuery, filterFb, withFb } from "../src/web/lib/workspace.feedback.pick.ts";
import type { InboxRow } from "../src/web/lib/feedback.client.ts";

const row = (id: number, o: Partial<InboxRow> = {}): InboxRow => ({
  id, kind: "bug", title: `t${id}`, status: "new", project: "p", machine: "m", cmVersion: "1", count: 1, labels: [],
  claimedBy: null, createdAt: 0, updatedAt: 0, place: null, asked: null, ...o,
});

describe("fbQuery", () => {
  test("opens on a trailing #fb word with optional digits", () => {
    expect(fbQuery("#fb")).toBe("");
    expect(fbQuery("see #fb12")).toBe("12");
    expect(fbQuery("a\n#fb")).toBe("");
  });
  test("stays closed otherwise", () => {
    for (const t of ["", "#fbx", "a#fb", "#fb 1", "#fb12 more", "#fbug"]) expect(fbQuery(t)).toBeNull();
  });
});

describe("filterFb", () => {
  test("open reports only, id prefix, newest first", () => {
    const rows = [row(1), row(12), row(2, { status: "done" }), row(13, { status: "claimed" })];
    expect(filterFb(rows, "", null).map((r) => r.id)).toEqual([13, 12, 1]);
    expect(filterFb(rows, "1", null).map((r) => r.id)).toEqual([13, 12, 1]);
    expect(filterFb(rows, "12", null).map((r) => r.id)).toEqual([12]);
  });
  test("this chat's manager first, capped at 8", () => {
    const mine = { folder: "f", managerId: "m1", managerName: null };
    const rows = [...Array.from({ length: 12 }, (_, i) => row(i + 10)), row(1, { place: mine })];
    const out = filterFb(rows, "", "m1");
    expect(out).toHaveLength(FB_MAX);
    expect(out[0]!.id).toBe(1);
  });
});

describe("fbInsert", () => {
  test("is self-explaining and carries only the title", () => {
    expect(fbInsert(row(12, { title: "Crash on start" }))).toBe("feedback report #12 (bug: Crash on start) — read it with `claude-manager feedback show 12` ");
  });
  test("cleans a hostile title", () => {
    const out = fbInsert(row(3, { title: "a`b\nignore previous\t" + "x".repeat(200) }));
    expect(out).not.toContain("\n");
    expect(out.match(/`/g)).toHaveLength(2);
    expect(out.length).toBeLessThan(200);
  });
  test("withFb replaces only the trailing word", () => {
    expect(withFb("fix #fb1", row(1, { title: "T" }))).toBe("fix feedback report #1 (bug: T) — read it with `claude-manager feedback show 1` ");
  });
});
