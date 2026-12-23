import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteFacets } from "../src/notes/notes.types.ts";
import { activeFilters, emptyNotes, NoteFilterBar, type NoteFilterBarProps } from "../src/web/components/notes.filter.tsx";
import { NO_FILTER, type NoteFilter } from "../src/web/lib/notes.view.ts";

const noop = () => undefined;
const nameOf = (s: string) => (s === "abc" ? "parrot" : undefined);
const roots = [{ id: "/Users/me/Projects/shop", name: "shop", path_display: "~/Projects/shop" }];
const facets: NoteFacets = { kind: { recording: 2, voice: 1, text: 9 }, by: { me: 8, managers: 4, workers: 0 }, tags: [{ tag: "work", count: 5 }, { tag: "home", count: 1 }], projects: [{ project: "_global", count: 7 }, { project: "-Users-me-Projects-shop", count: 5 }] };
const base: NoteFilterBarProps = { filter: NO_FILTER, onFilter: noop, facets, tags: [], authors: ["owner"], roots, nameOf, by: "date", onGroupBy: noop, surface: "page" };
const bar = (o: Partial<NoteFilterBarProps> = {}) => renderToStaticMarkup(createElement(NoteFilterBar, { ...base, ...o }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** The markup of the group with this accessible name. */
const group = (html: string, label: string) => new RegExp(`<div [^>]*aria-label="${label}"[^>]*>(.*?)</div>`).exec(html)?.[1] ?? "";
const F = (o: Partial<NoteFilter>): NoteFilter => ({ ...NO_FILTER, ...o });

describe("kind chips", () => {
  test("All, Recordings, Voice and Text with their counts; All is their sum", () => {
    expect(text(group(bar(), "Kind of note"))).toBe("All 12 Recordings 2 Voice 1 Text 9");
    expect(bar()).toMatch(/aria-label="Kind of note" class="[^"]*flex-wrap/); // never cut at the edge of the list
  });
  test("the chosen kind is the pressed one, and every chip is 44 px on phones", () => {
    const chips = group(bar({ filter: F({ kind: "voice" }) }), "Kind of note");
    expect(chips.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(chips).toMatch(/aria-pressed="true"[^>]*>(<svg.*?<\/svg>)Voice/);
    expect(chips.match(/max-sm:min-h-touch max-sm:min-w-touch/g)).toHaveLength(4);
  });
  test("a host without facets: the same chips and tags, without numbers", () => {
    const out = bar({ facets: undefined, tags: [{ tag: "work", count: 3 }] });
    expect(text(group(out, "Kind of note"))).toBe("All Recordings Voice Text");
    expect(text(group(out, "Tag"))).toBe("#work");
    expect(out).toContain(">shop</option>");
  });
});

describe("the filter popover", () => {
  test("has Project, Written by, Tag and Group by, each choice with its count", () => {
    const out = bar({ filter: F({ scope: { kind: "project", id: "/Users/me/Projects/shop" }, tag: "work" }), by: "tag" });
    expect(out).toContain('aria-label="Filter, 2 on"');
    expect(out).toContain('<option value="global">Global (7)</option>');
    expect(out).toContain('<option value="/Users/me/Projects/shop" selected="">shop (5)</option>');
    expect(text(group(out, "Written by"))).toBe("Anyone Me 8 Managers 4 Workers 0");
    expect(text(group(out, "Tag"))).toBe("#work 5 #home 1");
    expect(group(out, "Tag")).toMatch(/aria-pressed="true"[^>]*><span[^>]*>#work/);
    expect(group(out, "Group by")).toMatch(/aria-pressed="true"[^>]*>Tag</);
  });
  test("a chosen tag that no note has any more can still be taken off; many tags get a search", () => {
    expect(text(group(bar({ filter: F({ tag: "gone" }) }), "Tag"))).toStartWith("#gone 0");
    expect(bar()).not.toContain("Find a tag");
    expect(bar({ facets: { ...facets, tags: Array.from({ length: 13 }, (_, i) => ({ tag: `t${i}`, count: 1 })) } })).toContain("Find a tag");
  });
});

describe("active filters", () => {
  const all = F({ scope: { kind: "project", id: "-Users-me-Projects-shop" }, by: "managers", author: "manager:abc", tag: "work", kind: "text", q: "x" });
  test("each one from the popover is a chip that takes only itself off", () => {
    expect(activeFilters(all, roots as NoteFilterBarProps["roots"], nameOf)).toEqual([
      { id: "scope", label: "shop", off: { scope: { kind: "all" } } }, { id: "by", label: "By managers", off: { by: null } },
      { id: "author", label: "By parrot", off: { author: null } }, { id: "tag", label: "#work", off: { tag: null } },
    ]);
    const out = group(bar({ filter: all }), "Active filters");
    expect(out.match(/aria-label="Remove filter: /g)).toHaveLength(4);
    expect(out).toContain(">Clear all</button>");
  });
  test("with none there is no row for them", () => {
    expect(bar({ filter: F({ kind: "text", q: "x" }) })).not.toContain('aria-label="Active filters"');
  });
});

describe("an empty list says why", () => {
  const say = (o: Partial<NoteFilter>, onNew?: () => void) => emptyNotes(F(o), roots as NoteFilterBarProps["roots"], nameOf, { onClear: noop, onNew });
  test("no notes at all: New note, when the page can write", () => {
    expect(say({}, noop)).toMatchObject({ title: "No notes yet", action: { label: "New note" } });
    expect(say({}).action).toBeUndefined();
  });
  test("the Voice filter explains where voice notes come from", () => {
    expect(say({ kind: "voice" })).toMatchObject({ line: "Notes you speak with the mic in a note appear here.", secondary: { label: "Show all notes" } });
  });
  test("no match: names every filter and offers Clear all", () => {
    expect(say({ kind: "voice", tag: "work", q: " budget " })).toMatchObject({ title: "No notes match", line: "Nothing fits Voice + #work + “budget”.", secondary: { label: "Clear all" } });
  });
});
