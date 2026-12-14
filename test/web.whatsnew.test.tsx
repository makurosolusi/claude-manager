import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteCategory, NoteItem, Release, WhatsnewView } from "../src/whatsnew/whatsnew.types.ts";
import { buildKey } from "../src/whatsnew/whatsnew.types.ts";
import { WhatsnewLink } from "../src/web/components/whatsnew.entry.tsx";
import { UpdateToast } from "../src/web/components/whatsnew.toast.tsx";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { crumbs } from "../src/web/lib/shell.routes.ts";
import {
  loadWhatsnew, markAllSeen, markToast, resetWhatsnew, toastDue, toastText, whatsnewState, WHATSNEW_IO,
} from "../src/web/lib/whatsnew.client.ts";
import {
  filterReleases, groupByCategory, jumpLinks, openAtFirst, pinnedOf, releaseDate, releaseLabel, toggleCategory, tryHref,
} from "../src/web/lib/whatsnew.filter.ts";
import { WhatsnewBody, type WhatsnewBodyProps } from "../src/web/pages/whatsnew.page.tsx";

// test-only fixtures
const item = (id: string, category: NoteCategory, over: Partial<NoteItem> = {}): NoteItem =>
  ({ id, category, title: `Title ${id}`, body: "", highlight: false, links: [], ...over });
const UNRELEASED: Release = { version: null, date: "2026-12-14", items: [
  item("u1", "new", { title: "Tasks board", body: "Drag cards", highlight: true, links: [{ label: "Open Tasks", href: "#/workspace?view=tasks" }] }),
  item("u2", "fixed", { title: "Sidebar order", highlight: true }),
] };
const V2: Release = { version: "3.22.0", date: "2026-12-10", items: [
  item("a", "breaking", { title: "Shell tokens gone", body: "Use a CONNECTION instead" }),
  item("b", "new", { highlight: true, links: [{ label: "Open Remotes", href: "#/remotes" }, { label: "Docs", href: "https://example.test" }] }),
  item("c", "new", { highlight: true }), item("d", "improved", { highlight: true }), item("e", "new", { highlight: true }),
] };
const V1: Release = { version: "3.21.0", date: "2026-11-30", items: [item("f", "improved", { title: "Faster search" })] };
const RELEASES = [UNRELEASED, V2, V1];
const view = (over: Partial<WhatsnewView> = {}): WhatsnewView => ({
  version: "3.22.0", builtAt: "2026-12-14T08:00:00.000Z", releases: RELEASES, total: 3, unread: 7,
  seen: { version: "3.21.0", unreleasedIds: [], toastFor: null }, ...over,
});
const none = new Set<NoteCategory>();
const noop = () => {};
const body = (over: Partial<WhatsnewBodyProps> = {}) => renderToStaticMarkup(
  <WhatsnewBody view={view()} older={[]} q="" cats={none} onQuery={noop} onToggle={noop} onMarkAll={noop} onOlder={noop} onCloseError={noop} {...over} />,
);
const realIo = { ...WHATSNEW_IO };
afterEach(() => { Object.assign(WHATSNEW_IO, realIo); resetWhatsnew(); });

describe("whatsnew filter and grouping", () => {
  test("no search and no category keeps every release as it is", () => {
    expect(filterReleases(RELEASES, "  ", none)).toEqual(RELEASES);
  });

  test("search is case-insensitive over title and body, and drops releases left empty", () => {
    expect(filterReleases(RELEASES, "connection", none).map((r) => r.version)).toEqual(["3.22.0"]);
    expect(filterReleases(RELEASES, "TASKS", none)[0]!.items.map((i) => i.id)).toEqual(["u1"]);
    expect(filterReleases(RELEASES, "nothing like this", none)).toEqual([]);
  });

  test("categories narrow the items; search and categories combine", () => {
    const fixedOnly = filterReleases(RELEASES, "", new Set<NoteCategory>(["fixed"]));
    expect(fixedOnly.flatMap((r) => r.items.map((i) => i.id))).toEqual(["u2"]);
    const both = filterReleases(RELEASES, "search", new Set<NoteCategory>(["improved", "breaking"]));
    expect(both.flatMap((r) => r.items.map((i) => i.id))).toEqual(["f"]);
  });

  test("toggling a category adds it, toggling again removes it", () => {
    const on = toggleCategory(none, "new");
    expect([...on]).toEqual(["new"]);
    expect([...toggleCategory(on, "new")]).toEqual([]);
    expect(none.size).toBe(0);
  });

  test("at most 3 highlights are pinned, and the rest is grouped by category in chip order", () => {
    expect(pinnedOf(V2).map((i) => i.id)).toEqual(["b", "c", "d"]);
    expect(groupByCategory(V2).map((g) => [g.category, g.items.map((i) => i.id)])).toEqual([["new", ["e"]], ["breaking", ["a"]]]);
  });

  test("Unreleased is labelled with its build date; releases with their version and date", () => {
    expect([releaseLabel(UNRELEASED), releaseDate(UNRELEASED)]).toEqual(["Unreleased", "built 2026-12-14"]);
    expect([releaseLabel(V2), releaseDate(V2)]).toEqual(["v3.22.0", "2026-12-10"]);
  });

  test("Unreleased and the newest release start open, older ones collapsed; a filter opens all", () => {
    expect(RELEASES.map((_, i) => openAtFirst(RELEASES, i, false))).toEqual([true, true, false]);
    expect(RELEASES.map((_, i) => openAtFirst(RELEASES, i, true))).toEqual([true, true, true]);
  });

  test("only #/ links are jump links; Try it goes to the first one, none without a link", () => {
    expect(jumpLinks(V2.items[1]!)).toEqual([{ label: "Open Remotes", href: "#/remotes" }]);
    expect(tryHref(V2.items[1]!)).toBe("#/remotes");
    expect(tryHref(V2.items[2]!)).toBeNull();
    expect(tryHref(item("x", "new", { links: [{ label: "Bad", href: "javascript:alert(1)" }] }))).toBeNull();
  });
});

describe("whatsnew page", () => {
  test("Unreleased comes first, then releases newest first, and only the older one is collapsed", () => {
    const html = body();
    const order = [...html.matchAll(/data-release="([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["unreleased", "3.22.0", "3.21.0"]);
    expect(html).toMatch(/<details open="" [^>]*data-release="unreleased"/);
    expect(html).toMatch(/<details open="" [^>]*data-release="3.22.0"/);
    expect(html).not.toMatch(/<details open="" [^>]*data-release="3.21.0"/);
    expect(html).toContain("built 2026-12-14");
  });

  test("Try it buttons link to the jump target, and an item without a link has none", () => {
    const html = body();
    expect(html).toMatch(/<a href="#\/workspace\?view=tasks"[^>]*aria-label="Try it: Tasks board"/);
    expect(html).toMatch(/<a href="#\/remotes"[^>]*aria-label="Try it: Title b"/);
    expect(html).not.toContain("Try it: Sidebar order");
    expect(html).not.toContain("https://example.test");
    expect(html.match(/aria-label="Try it:/g)!.length).toBe(2);
  });

  test("category chips and search are there; a filter that matches nothing says so", () => {
    expect(body()).toContain('aria-pressed="false"');
    for (const label of ["New", "Improved", "Fixed", "Breaking"]) expect(body()).toContain(`>${label}</button>`);
    expect(body({ q: "zzz" })).toContain("No changes match");
  });

  test("Mark all as seen is offered while something is unread, and disabled when all is seen", () => {
    expect(body()).toMatch(/<button[^>]*>Mark all as seen<\/button>/);
    expect(body()).not.toMatch(/<button[^>]*disabled=""[^>]*>Mark all as seen/);
    expect(body({ view: view({ unread: 0 }) })).toMatch(/<button[^>]*disabled=""[^>]*>Mark all as seen/);
  });

  test("Show older appears while releases remain on the server", () => {
    expect(body()).not.toContain("Show older");
    expect(body({ view: view({ total: 12 }) })).toContain("Show older");
  });

  test("the palette finds the page by its name and by changelog words; the crumb names it", () => {
    for (const q of ["what", "changelog"]) expect(mergeItems(q, [], [])[0]).toMatchObject({ label: "What's new", href: "#/whatsnew" });
    expect(mergeItems("faces", [], [])[0]).toMatchObject({ label: "Bot faces", hint: "Agents" });
    expect(crumbs("/whatsnew")).toEqual([{ label: "What's new" }]);
  });
});

describe("whatsnew unread dot and toast", () => {
  /** A fake server: Mark all as seen clears unread, the toast mark only remembers the build key. */
  const fakeServer = () => {
    let v = view();
    const puts: unknown[] = [];
    WHATSNEW_IO.get = async () => v;
    WHATSNEW_IO.put = async (b) => {
      puts.push(b);
      v = "all" in b ? { ...v, unread: 0, seen: { ...v.seen, version: v.version } } : { ...v, seen: { ...v.seen, toastFor: b.toastFor } };
      return v;
    };
    return { puts, setView: (next: WhatsnewView) => { v = next; } };
  };
  const dot = (unread: number) => renderToStaticMarkup(<WhatsnewLink unread={unread} />);

  test("the entry shows a dot and the unread count while something is unread, none at 0", () => {
    expect(dot(3)).toContain("data-unread-dot");
    expect(dot(3)).toContain(", 3 unread");
    expect(dot(3)).toContain('href="#/whatsnew"');
    expect(dot(0)).not.toContain("data-unread-dot");
    expect(renderToStaticMarkup(<WhatsnewLink unread={2} rail />)).toContain("data-unread-dot");
  });

  test("the toast does not clear the dot; only Mark all as seen does", async () => {
    const server = fakeServer();
    await loadWhatsnew();
    expect(whatsnewState().view!.unread).toBe(7);
    await markToast(buildKey(view()));
    expect(whatsnewState().view!.unread).toBe(7);
    await markAllSeen();
    expect(whatsnewState().view!.unread).toBe(0);
    expect(server.puts).toEqual([{ toastFor: "3.22.0+2026-12-14T08:00:00.000Z" }, { all: true }]);
  });

  test("the toast is due once per build: not after it showed, again for a new build, never with nothing unread", async () => {
    const server = fakeServer();
    await loadWhatsnew();
    expect(toastDue(whatsnewState().view)).toBe(true);
    await markToast(buildKey(whatsnewState().view!));
    expect(toastDue(whatsnewState().view)).toBe(false);
    server.setView(view({ builtAt: "2026-12-15T08:00:00.000Z", seen: whatsnewState().view!.seen }));
    await loadWhatsnew(true);
    expect(toastDue(whatsnewState().view)).toBe(true);
    expect(toastDue(view({ unread: 0 }))).toBe(false);
    expect(toastDue(undefined)).toBe(false);
  });

  test("a failed load keeps the error for the page", async () => {
    WHATSNEW_IO.get = async () => { throw new Error("GET /api/whatsnew failed (500): boom"); };
    await loadWhatsnew();
    expect(whatsnewState().error?.message).toContain("boom");
  });

  test("the toast says the version and the count, and View opens the page", () => {
    expect(toastText({ version: "3.22.0", unread: 1 })).toBe("Updated to 3.22.0 · 1 change");
    const html = renderToStaticMarkup(<UpdateToast view={{ version: "3.22.0", unread: 4 }} onClose={noop} />);
    expect(html).toContain("Updated to 3.22.0 · 4 changes");
    expect(html).toMatch(/<a href="#\/whatsnew"[^>]*>View<\/a>/);
  });
});
