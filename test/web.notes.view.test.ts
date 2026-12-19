import { describe, expect, test } from "bun:test";
import { NOTE_TEMPLATES } from "../src/notes/notes.types.ts";
import { templateBody } from "../src/notes/notes.templates.ts";
import { actionItems, ago, EMPTY_NOTE, groupNotes, parseTags, previewOf, projectOf, scopeOf, sortNotes, tagCounts, TEMPLATE_CHOICES, timesTitle, titleOf } from "../src/web/lib/notes.view.ts";
import { cwdFor } from "../src/web/pages/notes.page.tsx";
import { activeChat } from "../src/web/lib/notes.actions.use.ts";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const n = (id: string, pinned: boolean, updated: string, tags: string[] = []) => ({ id, pinned, updated, tags });

describe("notes list order", () => {
  test("pinned notes come first, then the newest change", () => {
    const sorted = sortNotes([n("old", false, "2026-12-01T00:00:00Z"), n("pin-old", true, "2026-11-01T00:00:00Z"), n("new", false, "2026-12-17T00:00:00Z"), n("pin-new", true, "2026-12-10T00:00:00Z")]);
    expect(sorted.map((x) => x.id)).toEqual(["pin-new", "pin-old", "new", "old"]);
  });
  test("sorting leaves the input as it was", () => {
    const input = [n("a", false, "2026-01-01T00:00:00Z"), n("b", true, "2026-01-01T00:00:00Z")];
    sortNotes(input);
    expect(input.map((x) => x.id)).toEqual(["a", "b"]);
  });
  test("tags are counted, most used first", () => {
    expect(tagCounts([n("1", false, "", ["a", "b"]), n("2", false, "", ["b"]), n("3", false, "", ["c", "b"])])).toEqual([{ tag: "b", count: 3 }, { tag: "a", count: 1 }, { tag: "c", count: 1 }]);
  });
  test("tags typed in the box are lowercase, without # and without repeats", () => {
    expect(parseTags("#Work, work  #Idea,,")).toEqual(["work", "idea"]);
  });
});

describe("dates", () => {
  const ago2 = (iso: string) => ago(iso, NOW);
  test("says how long ago, in the owner's words", () => {
    expect(ago2("2026-12-18T11:59:50Z")).toBe("Just now");
    expect(ago2("2026-12-18T11:55:00Z")).toBe("5 min ago");
    expect(ago2("2026-12-18T09:00:00Z")).toBe("3 h ago");
    expect(ago2("2026-12-17T08:00:00Z")).toBe("Yesterday");
    expect(ago2("not a date")).toBe("");
  });
});

describe("row title, preview and sections", () => {
  test("a note without its own title is named by its first line; one with no text says Empty note", () => {
    expect(titleOf({ title: "Sprint", excerpt: "body" })).toBe("Sprint");
    expect(titleOf({ title: "Untitled note", excerpt: "\n## **Call** the [bank](https://x.y)\nthen pay" })).toBe("Call the bank");
    expect(titleOf({ title: "  ", excerpt: "- [ ] buy milk" })).toBe("buy milk");
    expect(titleOf({ title: "Untitled note" })).toBe(EMPTY_NOTE);
    expect(titleOf({ title: "", excerpt: "---\n\n" })).toBe(EMPTY_NOTE);
  });
  test("the preview is the plain text after the title, headings left out", () => {
    expect(previewOf({ title: "Meeting", excerpt: "## Attendees\n\n- Ana and `Bo`\n## Agenda\n1. ship it" })).toBe("Ana and Bo ship it");
    expect(previewOf({ title: "Untitled note", excerpt: "First line\nsecond *line*" })).toBe("second line");
    expect(previewOf({ title: "Meeting", excerpt: templateBody("meeting") })).toBe("");
    expect(previewOf({ title: "x" })).toBe("");
  });
  test("one relative time; both full times in its tooltip", () => {
    const t = timesTitle({ created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z" });
    expect(t).toStartWith("Updated ");
    expect(t).toContain("\nCreated ");
  });
  test("Pinned, Today, This week, Earlier; empty sections are left out", () => {
    const local = new Date(NOW);
    const at = (daysBack: number, h: number) => new Date(local.getFullYear(), local.getMonth(), local.getDate() - daysBack, h).toISOString();
    const g = groupNotes([n("old", false, at(30, 9)), n("week", false, at(3, 9)), n("pin", true, at(40, 9)), n("today", false, at(0, 0)), n("today2", false, at(0, 1))], NOW);
    expect(g.map((s) => [s.group, s.items.map((x) => x.id)])).toEqual([["Pinned", ["pin"]], ["Today", ["today2", "today"]], ["This week", ["week"]], ["Earlier", ["old"]]]);
    expect(groupNotes([n("a", false, at(0, 1))], NOW).map((s) => s.group)).toEqual(["Today"]);
  });
});

describe("templates", () => {
  test("the menu offers blank, Meeting, Idea and Daily, matching the host's templates", () => {
    expect(TEMPLATE_CHOICES.map((t) => t.id)).toEqual(["none", "meeting", "idea", "daily"]);
    expect([...NOTE_TEMPLATES].sort()).toEqual(TEMPLATE_CHOICES.map((t) => t.id).sort());
  });
  test("a Meeting note starts with decisions and action items, Daily with a plan", () => {
    expect(templateBody("meeting")).toContain("## Decisions");
    expect(actionItems(templateBody("meeting"))).toEqual([]); // the empty "- [ ] " line is not an item until it has text
    expect(templateBody("daily")).toContain("## Plan for today");
    expect(templateBody("idea")).toContain("## The idea");
  });
});

describe("action items and scope", () => {
  test("checklist lines become items, each with its task number once made", () => {
    const items = actionItems("## Action items\n\n- [ ] Call the bank\n- [x] Send the file (T-52)\nplain line");
    expect(items.map((i) => [i.text, i.checked, i.taskNo])).toEqual([["Call the bank", false, null], ["Send the file", true, 52]]);
    expect(items[0]!.key).toBe("call-the-bank");
  });
  test("the scope comes from the link: a project, global, or everything", () => {
    expect(projectOf(scopeOf(new URLSearchParams("root=r1")))).toBe("r1");
    expect(projectOf(scopeOf(new URLSearchParams("scope=global")))).toBe("_global");
    expect(projectOf(scopeOf(new URLSearchParams("")))).toBeUndefined();
  });
  test("tasks go to the scope's project, else the folder a manager runs in, else the first", () => {
    const roots = [{ id: "a", name: "A" }, { id: "b", name: "B", manager: true }] as never[];
    expect(cwdFor({ kind: "project", id: "z" }, roots)).toBe("z");
    expect(cwdFor({ kind: "all" }, roots)).toBe("b");
    expect(cwdFor({ kind: "global" }, [{ id: "a", name: "A" }] as never[])).toBe("a");
    expect(cwdFor({ kind: "all" }, [])).toBeUndefined();
  });
  test("Summarise goes to the chat the page was opened from, else the first running manager", async () => {
    const list = (async () => ({ managers: [{ id: "m-done", status: "exited" }, { id: "m-live", status: "working" }] })) as never;
    expect(await activeChat("opened-from", list)).toBe("opened-from");
    expect(await activeChat(undefined, list)).toBe("m-live");
    expect(await activeChat(undefined, (async () => ({ managers: [] })) as never)).toBeNull();
  });
});
