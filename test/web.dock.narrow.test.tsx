import { describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beside, cardCount, TitleRow } from "../src/web/components/workspace.dock.cards.tsx";
import { NeedsListedTile } from "../src/web/components/workspace.dock.needs.tile.tsx";
import { facesShown } from "../src/web/components/workspace.dock.team.tsx";
import { DockTile } from "../src/web/components/workspace.dock.tile.tsx";

// The Overview stays readable at 240 and 340 px (T-1662). test-only fixtures
const tile = (over: Partial<ComponentProps<typeof DockTile>>) => renderToStaticMarkup(createElement(DockTile, {
  id: "coming", title: "Reminders", fact: "1 due", open: false, wide: false, onToggle: () => {}, children: null, ...over,
}));

describe("a narrow Overview stays readable", () => {
  test("a tile's fact wraps to two lines, keeps its number and can warn", () => {
    const out = tile({ warn: true });
    expect(out).toMatch(/<span title="1 due" class="[^"]*line-clamp-2[^"]*text-tone-warning-fg[^"]*"><span><svg[^>]*lucide-clock.*?<\/svg>1 due</);
    expect(out).not.toContain("sr-only"); // no separate mark in a tile
    expect(tile({})).not.toContain("tone-warning");
  });
  test("a card keeps its icon closed and open", () => {
    for (const open of [false, true]) {
      expect(tile({ id: "notes", open })).toContain("lucide-notebook-pen");
      expect(tile({ id: "work", open })).toContain("lucide-list-checks");
      expect(tile({ id: "needs", open })).toMatch(/lucide-(circle-help|circle-question)/);
      expect(tile({ id: "requests", open })).toContain("lucide-clipboard-list");
    }
    expect(tile({ id: "work", open: true })).toMatch(/lucide-chevron-right[\s\S]*lucide-list-checks[\s\S]*>Reminders</);
  });
  test("a closed tile's grip stands last and shows at every width from sm up; its menu only on hover, before it", () => {
    const noop = () => {};
    const out = tile({ reorder: { over: false, onMove: noop, onDragStart: noop, onDragEnd: noop, onDragOver: noop, onDrop: noop }, menu: createElement("i", { "data-menu": true }) });
    expect(out).toMatch(/<span class="[^"]*max-sm:hidden[^"]*opacity-60[^"]*"><button[^>]*draggable/);
    expect(out).toMatch(/<span class="inline-flex opacity-0 [^"]*"><i data-menu="true"><\/i><\/span><span class="[^"]*opacity-60/);
    // No width of the tile hides it.
    expect(out).not.toContain("/tile");
    // The title keeps room for both at all times, so it wraps the same idle and on hover; a phone for "⋯".
    for (const room of ["max-sm:pr-10", "sm:pr-11"]) expect(out).toContain(room);
    expect(out).not.toMatch(/group-hover\/slot:pr-|group-focus-within\/slot:pr-/);
  });
  test("a small card's title wraps and is never cut; the open card keeps its one line", () => {
    const classOf = (html: string) => /<span title="Sedang berjalan" class="([^"]*)">Sedang berjalan</.exec(html)![1]!.split(" ");
    const closed = tile({ id: "now", title: "Sedang berjalan", head: createElement("i") });
    expect(classOf(closed)).toContain("break-words");
    expect(classOf(closed)).not.toContain("truncate");
    // Its row grows with it instead of hiding the second line.
    expect(closed).toMatch(/<span class="(?![^"]*\bh-5\b)[^"]*"><span title="Sedang berjalan"/);
    expect(classOf(tile({ id: "now", title: "Sedang berjalan", open: true }))).toContain("truncate");
    const listed = renderToStaticMarkup(createElement(NeedsListedTile, { title: "Sedang berjalan", count: 2, wide: false }));
    expect(classOf(listed)).not.toContain("truncate");
  });
  test("tiles of one row are as tall as each other", () => {
    expect(tile({})).toMatch(/<summary[^>]*class="[^"]*\bh-full\b/);
  });
  test("the title is cut only after what stands beside it has wrapped out of sight", () => {
    const out = renderToStaticMarkup(createElement(TitleRow, { title: "Working now", children: createElement("i") }));
    expect(out).toContain("flex-wrap");
    expect(out).toContain("overflow-hidden");
  });
  test("a block's mark says the number once; an uncounted or other number stays in the words", () => {
    expect(beside("2 open", cardCount(2, "a", "b"))).toBe("open");
    expect(beside("1 waits for you", cardCount(3, "a", "b"))).toBe("1 waits for you");
    expect(beside("24 pictures", cardCount(24, "a", "b", { more: true }))).toBe("24 pictures");
  });
  test("the faces fill one row, the rest become +N", () => {
    expect(facesShown(1000, 9)).toBe(9);
    const few = facesShown(200, 11);
    expect(few).toBeGreaterThan(0);
    expect(few * 22 + (few - 1) * 6 + 6 + 28).toBeLessThanOrEqual(200);
  });
});
