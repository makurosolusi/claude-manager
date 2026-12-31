import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";
import type { NoteCategory, NoteItem, Release, WhatsnewView } from "../src/whatsnew/whatsnew.types.ts";
import { WhatsnewLink } from "../src/web/components/whatsnew.entry.tsx";
import { armUpdateToast, UPDATE_TOAST_MS, UpdateToast, WhatsnewToast }from "../src/web/components/whatsnew.toast.tsx";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { crumbs } from "../src/web/lib/shell.routes.ts";
import {
  loadRest, loadWhatsnew, markAllSeen, markToast, refreshOn, resetWhatsnew, toastDue, toastKey, toastText, whatsnewState, WHATSNEW_IO, WHATSNEW_MAX_PAGE,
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

  test("Mark all as seen is offered only while something is still unread, and not while the page marks itself", () => {
    expect(body()).toMatch(/<button[^>]*>Mark all as seen<\/button>/);
    expect(body({ view: view({ unread: 0 }) })).not.toContain("Mark all as seen");
    expect(body({ opening: true })).not.toContain("Mark all as seen");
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
    await markToast(toastKey(view()));
    expect(whatsnewState().view!.unread).toBe(7);
    await markAllSeen();
    expect(whatsnewState().view!.unread).toBe(0);
    expect(server.puts).toEqual([{ toastFor: toastKey(view()) }, { all: true }]);
  });

  test("the toast is due once per build: not after it showed, again when the notes change, never with nothing unread", async () => {
    const server = fakeServer();
    await loadWhatsnew();
    expect(toastDue(whatsnewState().view)).toBe(true);
    await markToast(toastKey(whatsnewState().view!));
    expect(toastDue(whatsnewState().view)).toBe(false);
    const seen = whatsnewState().view!.seen;
    server.setView(view({ releases: [{ ...UNRELEASED, items: [...UNRELEASED.items, item("u3", "new")] }, V2, V1], seen }));
    await loadWhatsnew(true);
    expect(toastDue(whatsnewState().view)).toBe(true);
    expect(toastDue(view({ unread: 0 }))).toBe(false);
    expect(toastDue(undefined)).toBe(false);
  });

  test("a source run restarted with the same notes keeps the toast key, so the toast does not come back", () => {
    const first = view({ builtAt: "2026-12-14T08:00:00.000Z" });
    const restarted = view({ builtAt: "2026-12-14T09:30:00.000Z", seen: { ...first.seen, toastFor: toastKey(first) } });
    expect(toastKey(restarted)).toBe(toastKey(first));
    expect(toastDue(restarted)).toBe(false);
    expect(toastKey(view({ version: "3.23.0" }))).not.toBe(toastKey(first));
    expect(toastKey(first).length).toBeLessThanOrEqual(200); // the server's cap on toastFor
  });

  test("the view is read again when dataVersion moves, once for many callers, and not for the same version", async () => {
    let gets = 0;
    WHATSNEW_IO.get = async () => (gets++, view());
    await Promise.all([refreshOn(1), refreshOn(1)]);
    expect(gets).toBe(1);
    await refreshOn(1);
    expect(gets).toBe(1);
    await Promise.all([refreshOn(2), refreshOn(2)]);
    expect(gets).toBe(2);
    await refreshOn(undefined);
    expect(gets).toBe(2);
  });

  test("a search reads every remaining release in the largest pages, so it covers the whole build", async () => {
    const all = Array.from({ length: 73 }, (_, i): Release => ({ version: `1.${i}.0`, date: null, items: [] }));
    const asked: [number, number | undefined][] = [];
    WHATSNEW_IO.get = async (offset, limit) => (asked.push([offset, limit]), view({ releases: all.slice(offset, offset + (limit ?? 10)), total: all.length }));
    const rest = await loadRest(10, all.length);
    expect(rest.map((r) => r.version)).toEqual(all.slice(10).map((r) => r.version));
    expect(asked).toEqual([[10, WHATSNEW_MAX_PAGE], [60, WHATSNEW_MAX_PAGE]]);
    WHATSNEW_IO.get = async () => view({ releases: [] });
    expect(await loadRest(3, 40)).toEqual([]); // a short build stops instead of looping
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

  test("the toast offers Go back, naming the version, only when there is one to go back to", () => {
    const say = (goBack?: { to: string; onClick: () => void }) => renderToStaticMarkup(<UpdateToast view={{ version: "3.22.0", unread: 1 }} onClose={noop} goBack={goBack} />);
    expect(say()).not.toContain("Go back");
    expect(say({ to: "3.21.0", onClick: noop })).toMatch(/<button data-slot="button"[^>]*>Go back to 3\.21\.0<\/button>/);
  });

  describe("on a brand-new install", () => {
    const realFetch = globalThis.fetch;
    const realWarn = console.warn;
    let restore = (): void => undefined;
    let root: Root;
    beforeAll(() => { restore = installTinyDom(); });
    afterAll(async () => { await Bun.sleep(20); restore(); });
    beforeEach(() => {
      // The toast's other reads (update state, session) have nothing to say here.
      globalThis.fetch = (async () => Response.json({ error: "none" }, { status: 404 })) as unknown as typeof fetch;
      console.warn = () => {};
      root = createRoot(tinyBox());
    });
    afterEach(() => {
      flushSync(() => root.unmount());
      globalThis.fetch = realFetch;
      console.warn = realWarn;
    });
    const settle = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(2); };
    const draw = async (dataVersion: number) => { flushSync(() => root.render(<WhatsnewToast dataVersion={dataVersion} />)); await settle(); };
    const boxes = () => (document.body.textContent ?? "").split("Updated to").length - 1;

    test("no box, the build is remembered once and the dot stays; the next build shows the box once", async () => {
      const server = fakeServer();
      await draw(1);
      expect(boxes()).toBe(0);
      expect(server.puts).toEqual([{ toastFor: toastKey(view()) }]);
      expect(whatsnewState().view!.unread).toBe(7);
      const next = view({ version: "3.23.0", seen: whatsnewState().view!.seen });
      server.setView(next);
      await draw(2);
      await draw(3);
      expect(boxes()).toBe(1);
      expect(server.puts).toEqual([{ toastFor: toastKey(view()) }, { toastFor: toastKey(next) }]);
    });

    test("an install that already recorded something is shown the box as before", async () => {
      for (const seen of [{ toastFor: "3.21.0+x" }, { marked: true as const }]) {
        resetWhatsnew();
        fakeServer().setView(view({ seen: { ...view().seen, ...seen } }));
        root.unmount();
        root = createRoot(tinyBox());
        await draw(1);
        expect(boxes()).toBe(1);
      }
    });

    test("a dashboard that may not write shows no box and no error", async () => {
      WHATSNEW_IO.get = async () => view();
      WHATSNEW_IO.put = async () => { throw new Error("PUT /api/whatsnew/seen failed (403): read-only"); };
      await draw(1);
      expect(boxes()).toBe(0);
      expect(document.body.textContent).not.toContain("read-only");
    });
  });

  describe("closing", () => {
    function target() {
      const handlers = new Set<(e: KeyboardEvent) => void>();
      return {
        handlers,
        addEventListener: (_t: string, h: (e: KeyboardEvent) => void) => void handlers.add(h),
        removeEventListener: (_t: string, h: (e: KeyboardEvent) => void) => void handlers.delete(h),
        press: (key: string) => handlers.forEach((h) => h({ key } as KeyboardEvent)),
      };
    }
    test("Esc closes it, other keys do not, and the cleanup detaches", () => {
      const t = target();
      let closed = 0;
      const off = armUpdateToast(() => closed++, t as never);
      t.press("Enter");
      expect(closed).toBe(0);
      t.press("Escape");
      expect(closed).toBe(1);
      off();
      expect(t.handlers.size).toBe(0);
    });
    test("it closes itself after UPDATE_TOAST_MS, not before; closing early cancels the timer", () => {
      jest.useFakeTimers();
      try {
        let closed = 0;
        armUpdateToast(() => closed++, target() as never);
        jest.advanceTimersByTime(UPDATE_TOAST_MS - 1);
        expect(closed).toBe(0);
        jest.advanceTimersByTime(1);
        expect(closed).toBe(1);
        const off = armUpdateToast(() => closed++, target() as never);
        off();
        jest.advanceTimersByTime(UPDATE_TOAST_MS);
        expect(closed).toBe(1);
      } finally { jest.useRealTimers(); }
    });
  });
});
