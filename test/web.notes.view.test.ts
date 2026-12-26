import { describe, expect, test } from "bun:test";
import { NOTE_TEMPLATES, type NoteMeta } from "../src/notes/notes.types.ts";
import { templateBody } from "../src/notes/notes.templates.ts";
import { listError, readGroups, toggleGroup, writeGroups } from "../src/web/lib/notes.list.use.ts";
import {
  actionItems, ago, atOf, cutGroups, EMPTY_NOTE, filterOf, groupNotes, heardParts, isFiltered, lineOf, NO_FILTER, parseTags, previewOf, projectNamer, projectOf, projectOptions, projectSlug, recordingWords, rowTime, scopeOf, sortNotes, tagCounts,
  templateChoices, timesTitle, titleOf, type NoteFilter,
} from "../src/web/lib/notes.view.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { cwdFor, filterHref, isHere, notesHref, openPatch } from "../src/web/pages/notes.page.tsx";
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
    expect(previewOf({ title: "Prices", excerpt: "Two came in.\n\n| Who | Price |\n| --- | :-: |\n| North | 120 |" })).toBe("Two came in. Who, Price North, 120");
    expect(previewOf({ title: "x" })).toBe("");
  });
  test("one relative time; both full times in its tooltip", () => {
    const t = timesTitle({ created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z" });
    expect(t).toStartWith("Updated ");
    expect(t).toContain("\nCreated ");
  });
});

describe("groups", () => {
  const local = new Date(NOW);
  const at = (daysBack: number, h: number) => new Date(local.getFullYear(), local.getMonth(), local.getDate() - daysBack, h).toISOString();
  const g = (id: string, updated: string, o: Partial<NoteMeta> = {}) => ({ id, pinned: false, updated, tags: [] as string[], project: "_global", ...o });
  const shape = (groups: { title: string; items: { id: string }[] }[]) => groups.map((s) => [s.title, s.items.map((x) => x.id)]);

  test("by date: Pinned, Today, Yesterday, This week, then a group per month; empty ones are left out", () => {
    const out = groupNotes([g("nov", at(30, 9)), g("dec", at(10, 9)), g("week", at(6, 0)), g("late", at(1, 23)), g("pin", at(40, 9), { pinned: true }), g("today", at(0, 0)), g("today2", at(0, 1)), g("nov2", at(31, 9)), g("bad", "?")], NOW);
    expect(shape(out)).toEqual([["Pinned", ["pin"]], ["Today", ["today2", "today"]], ["Yesterday", ["late"]], ["This week", ["week"]], ["December 2026", ["dec"]], ["November 2026", ["nov", "nov2"]], ["No date", ["bad"]]]);
    expect(out.map((s) => s.key)).toEqual(["pinned", "today", "yesterday", "week", "2026-12", "2026-11", "undated"]);
    expect(groupNotes([g("a", at(0, 1))], NOW).map((s) => s.title)).toEqual(["Today"]);
  });
  test("by kind: Recordings, Voice, Text; a note without a kind is known by its recording", () => {
    const out = groupNotes([g("t", at(0, 1)), g("v", at(0, 2), { kind: "voice" }), g("r", at(0, 3), { recording: { seconds: 5, state: "ready" } }), g("p", at(9, 3), { kind: "text", pinned: true })], NOW, "kind");
    expect(shape(out)).toEqual([["Recordings", ["r"]], ["Voice", ["v"]], ["Text", ["p", "t"]]]);
  });
  test("by tag: a note is under its first tag only, the biggest group first and untagged notes last", () => {
    const out = groupNotes([g("1", at(0, 1)), g("2", at(0, 2)), g("3", at(0, 3)), g("4", at(0, 4), { tags: ["work", "home"] }), g("5", at(0, 5), { tags: ["home"] }), g("6", at(0, 6), { tags: ["home"] })], NOW, "tag");
    expect(shape(out)).toEqual([["#home", ["6", "5"]], ["#work", ["4"]], ["No tag", ["3", "2", "1"]]]);
  });
  test("by project: named after the folder, Global last", () => {
    const nameOf = projectNamer([{ id: "/Users/me/Projects/my_shop", name: "my_shop" }]);
    const out = groupNotes([g("1", at(0, 1)), g("2", at(0, 2)), g("3", at(0, 3), { project: "-Users-me-Projects-my-shop" })], NOW, "project", nameOf);
    expect(shape(out)).toEqual([["my_shop", ["3"]], ["Global", ["2", "1"]]]);
  });
  test("the cut keeps true counts, draws nothing in a closed group and says how many rows are left", () => {
    const groups = [{ key: "a", title: "A", items: [1, 2, 3] }, { key: "b", title: "B", items: [4, 5, 6] }, { key: "c", title: "C", items: [7, 8] }, { key: "d", title: "D", items: [9] }];
    const cut = cutGroups(groups, (k) => k === "b", 4);
    expect(cut.groups.map((x) => [x.key, x.items.length, x.rows, x.open])).toEqual([["a", 3, [1, 2, 3], true], ["b", 3, [], false], ["c", 2, [7], true]]);
    expect(cut.left).toBe(2);
    expect(cutGroups(groups, () => false, 99).left).toBe(0);
  });
  test("a row's time follows the calendar like the groups", () => {
    expect(rowTime(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe("5 min ago");
    expect(rowTime(at(1, 23), NOW)).toBe("Yesterday");
    expect(rowTime(at(1, 23), NOW, true)).toMatch(/\d/);
    expect(rowTime(at(2, 23), NOW)).toBe(new Date(at(2, 23)).toLocaleDateString("en-US", { weekday: "short" }));
    expect(rowTime("nope", NOW)).toBe("");
  });
  test("a recording says its length, or what is happening to it", () => {
    expect(recordingWords({ seconds: 724, state: "ready" })).toBe("12:04");
    expect(recordingWords({ seconds: 724, state: "recording" })).toBe("Recording now");
    expect(recordingWords({ seconds: 724, state: "writing" })).toBe("Writing the text…");
  });
});

describe("closed groups and grouping are remembered", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  test("a group closes and opens again, for its own grouping only", () => {
    const s = mem();
    writeGroups(toggleGroup({ by: "kind", closed: ["date:today"] }, "voice"), s);
    expect(readGroups(s)).toEqual({ by: "kind", closed: ["date:today", "kind:voice"] });
    expect(toggleGroup(readGroups(s), "voice").closed).toEqual(["date:today"]);
  });
  test("nothing saved, garbage or blocked storage: by date, all open", () => {
    const s = mem();
    expect(readGroups(s)).toEqual({ by: "date", closed: [] });
    s.setItem("cm.notes.groups", "{nope");
    expect(readGroups(s)).toEqual({ by: "date", closed: [] });
    expect(readGroups({ getItem: () => { throw new Error("blocked"); }, setItem: () => undefined })).toEqual({ by: "date", closed: [] });
  });
});

describe("filters in the link", () => {
  const full: NoteFilter = { scope: { kind: "project", id: "/Users/me/x" }, kind: "voice", tag: "work", by: "managers", author: "manager:abc", q: "a b" };
  const hrefParams = (href: string) => new URLSearchParams(href.split("?")[1]);
  test("every filter survives the round trip; unknown values are ignored", () => {
    expect(filterOf(hrefParams(filterHref(new URLSearchParams(), full)))).toEqual(full);
    expect(filterOf(new URLSearchParams("kind=robot&by=robots"))).toEqual(NO_FILTER);
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(isFiltered({ ...NO_FILTER, kind: "text" })).toBe(true);
  });
  test("a filter change keeps the open note and the other filters; Clear all leaves only the note", () => {
    const params = new URLSearchParams("id=note0001&tag=work&chat=m1");
    expect(filterHref(params, { kind: "recording" })).toBe("#/notes?id=note0001&chat=m1&kind=recording&tag=work");
    expect(filterHref(params, NO_FILTER)).toBe("#/notes?id=note0001&chat=m1");
  });
  test("another project closes the open note", () => {
    expect(filterHref(new URLSearchParams("id=note0001"), { scope: { kind: "project", id: "p1" } })).toBe("#/notes?root=p1");
    expect(filterHref(new URLSearchParams("id=note0001&root=p1&q=x"), { scope: { kind: "all" } })).toBe("#/notes?q=x");
  });
});

describe("opening a note at what was said", () => {
  const params = new URLSearchParams("id=note0001&q=budget&at=3");
  test("a row with a spoken hit puts `at` in the link; every other way of opening drops it", () => {
    expect(notesHref(new URLSearchParams("q=budget"), openPatch("note0002", "4"))).toBe("#/notes?q=budget&at=4&id=note0002");
    expect(notesHref(params, openPatch("note0002"))).toBe("#/notes?q=budget&id=note0002");
    expect(notesHref(params, { id: undefined })).toBe("#/notes?q=budget");
  });
  test("a changed search drops `at`; another filter keeps it", () => {
    expect(filterHref(params, { q: "budge" })).toBe("#/notes?id=note0001&q=budge");
    expect(filterHref(params, NO_FILTER)).toBe("#/notes?id=note0001");
    expect(filterHref(params, { kind: "voice" })).toBe("#/notes?id=note0001&at=3&kind=voice&q=budget");
  });
  test("the same hit again is no new link, so the page jumps itself", () => {
    expect(isHere(params, "note0001", "3")).toBe(true);
    expect([isHere(params, "note0001", "v3"), isHere(params, "note0001"), isHere(params, "note0002", "3")]).toEqual([false, false, false]);
  });
  test("`at` names a segment (12) or a spoken passage (v2), counted from 1, else nothing", () => {
    expect([lineOf({ in: "recording", n: 12, text: "" }), lineOf({ in: "voice", n: 2, text: "" })]).toEqual(["12", "v2"]);
    expect([atOf(params), atOf(new URLSearchParams("at=v2"))]).toEqual(["3", "v2"]);
    for (const bad of ["", "at=", "at=0", "at=-1", "at=1.5", "at=x", "at=v", "at=v0", "at=2v"]) expect(atOf(new URLSearchParams(bad))).toBeUndefined();
  });
});

describe("the searched words in a spoken piece", () => {
  const marked = (text: string, q: string) => heardParts(text, q).filter((p) => p.hit).map((p) => p.text);
  test("from the start of a word, without regard to case or accents, and every word of the search", () => {
    expect(marked("The budget, then the Budgets.", "budg")).toEqual(["budg", "Budg"]);
    expect(marked("Ketemu di Café Déjà", "cafe deja")).toEqual(["Café", "Déjà"]);
    expect(marked("Café lagi", "café")).toEqual(["Café"]);
    expect(marked("release the list", "lis rel")).toEqual(["rel", "lis"]);
  });
  test("nothing rather than the wrong thing: no mark inside a word or for an empty search", () => {
    expect(marked("rebudget the plan", "budget")).toEqual([]);
    expect(marked("budget", "  ")).toEqual([]);
    expect(heardParts("a b", "zz")).toEqual([{ text: "a b", hit: false }]);
  });
  test("the parts put the text back together", () => {
    expect(heardParts("…so the Café budget…", "cafe bud").map((p) => p.text).join("")).toBe("…so the Café budget…");
  });
});

describe("projects in the filter", () => {
  const roots = [{ id: "/Users/me/Projects/shop", name: "shop", path_display: "~/Projects/shop" }, { id: "/Users/me/old/shop", name: "shop", path_display: "~/old/shop" }];
  test("a path, its masked form and the note's key are one project; an unknown key loses the home folder", () => {
    expect(new Set(["/Users/me/Projects/shop", "~/Projects/shop", "-Users-me-Projects-shop"].map(projectSlug))).toEqual(new Set(["Projects-shop"]));
    expect(projectNamer([])("-Users-me-Projects-gone")).toBe("gone");
    expect(projectNamer([])("_global")).toBe("Global");
  });
  test("open folders and projects with notes, most notes first, same names told apart, with no counts from an older host", () => {
    const facets = { kind: { recording: 0, voice: 0, text: 9 }, by: { me: 9, managers: 0, workers: 0 }, tags: [], projects: [{ project: "_global", count: 4 }, { project: "-Users-me-old-shop", count: 3 }, { project: "-Users-me-gone", count: 2 }] };
    expect(projectOptions(roots, facets, { kind: "all" })).toEqual([{ id: "/Users/me/old/shop", name: "~/old/shop", count: 3 }, { id: "-Users-me-gone", name: "gone", count: 2 }, { id: "/Users/me/Projects/shop", name: "~/Projects/shop", count: 0 }]);
    expect(projectOptions(roots.slice(0, 1), undefined, { kind: "project", id: "/Users/me/z" }).map((p) => [p.name, p.count])).toEqual([["shop", undefined], ["z", undefined]]);
  });
});

describe("a read that failed", () => {
  const off = new FilesError("GET", "/api/notes", 503, "off", "host-down");
  test("a stopped service says the list may be old; an unreachable app keeps trying; other errors say their own words", () => {
    expect(listError(off, true)).toBe("The app's background service is stopped, so this list may be out of date.");
    expect(listError(off, false)).toBe("The app's background service is stopped, so this cannot load.");
    const gone = listError(new FilesError("GET", "/api/notes", 0, "fetch failed"), false);
    expect(gone).toBe("Can't connect to the app. Trying again…");
    expect(gone).not.toContain("host");
    expect(listError(new FilesError("GET", "/api/notes", 400, "limit must be 1 to 200"), true)).toBe("limit must be 1 to 200");
  });
});

describe("templates", () => {
  test("the menu offers blank, Meeting, Idea and Daily, matching the host's templates", () => {
    expect(templateChoices().map((t) => t.id)).toEqual(["none", "meeting", "idea", "daily"]);
    expect([...NOTE_TEMPLATES].sort()).toEqual(templateChoices().map((t) => t.id).sort());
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
    expect(cwdFor({ kind: "project", id: "-Users-me-gone" }, roots)).toBe("b"); // a key is no folder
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
