import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { isNewNoteKey } from "../src/web/components/notes.float.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { SHOW_MORE_PANEL } from "../src/web/components/show.more.tsx";
import { clampRect, defaultRect, inOwnKeys, isNotesShortcut, MIN_H, MIN_W, moveRect, noteQuoteText, NOTES_PANEL_EVENT, openNotesPanel, PREF_KEY, readPref, resizeRect, writePref, type PanelRequest } from "../src/web/lib/notes.float.ts";
import { sortNotes } from "../src/web/lib/notes.view.ts";
import { valueLabel } from "../src/web/lib/settings.registry.ts";

const VW = 1400, VH = 900; // test-only viewport
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe("floating notes panel placement", () => {
  test("opens on the right and leaves room under it for the composer", () => {
    const r = defaultRect(VW, VH);
    expect(r.x + r.w).toBeLessThanOrEqual(VW);
    expect(r.x).toBeGreaterThan(VW / 2);
    expect(r.y + r.h).toBeLessThanOrEqual(VH - 150);
  });
  test("never shrinks below the minimum and keeps its header reachable", () => {
    const r = clampRect({ x: -5000, y: 9999, w: 10, h: 10 }, VW, VH);
    expect(r.w).toBe(MIN_W);
    expect(r.h).toBe(MIN_H);
    expect(r.x + r.w).toBeGreaterThan(0);
    expect(r.y).toBeLessThan(VH);
  });
  test("dragging is clamped to the screen", () => {
    const r = moveRect({ x: 100, y: 100, w: 400, h: 400 }, 99999, -99999, VW, VH);
    expect(r.x).toBeLessThan(VW);
    expect(r.y).toBe(0);
  });
  test("resizing from the corner grows, and stops at the minimum", () => {
    const base = { x: 100, y: 100, w: 400, h: 400 };
    expect(resizeRect(base, 50, 60, VW, VH)).toMatchObject({ w: 450, h: 460 });
    expect(resizeRect(base, -900, -900, VW, VH)).toMatchObject({ w: MIN_W, h: MIN_H });
  });
  test("docked resize from the left edge keeps the right edge in place", () => {
    const base = { x: 1000, y: 0, w: 400, h: 800 };
    const r = resizeRect(base, -100, 0, VW, VH, true);
    expect(r.w).toBe(500);
    expect(r.x + r.w).toBe(1400);
  });
});

describe("floating notes panel memory", () => {
  test("round-trips placement and dock choice", () => {
    const s = mem();
    writePref({ rect: { x: 300, y: 80, w: 420, h: 500 }, docked: true }, s);
    expect(readPref(VW, VH, s)).toEqual({ rect: { x: 300, y: 80, w: 420, h: 500 }, docked: true });
  });
  test("re-fits a remembered rect to a smaller window", () => {
    const s = mem();
    writePref({ rect: { x: 1300, y: 800, w: 400, h: 500 }, docked: false }, s);
    const p = readPref(800, 600, s);
    expect(p.rect.x).toBeLessThan(800);
    expect(p.rect.y).toBeLessThan(600);
  });
  test("garbage or missing storage gives the default", () => {
    const s = mem();
    s.setItem(PREF_KEY, "{nope");
    expect(readPref(VW, VH, s)).toEqual({ rect: defaultRect(VW, VH), docked: false });
    expect(readPref(VW, VH, { getItem: () => { throw new Error("blocked"); } })).toEqual({ rect: defaultRect(VW, VH), docked: false });
  });
});

describe("floating notes panel helpers", () => {
  test("shortcut is Alt plus Shift plus N only (Cmd/Ctrl+Shift+N is the browsers' Incognito)", () => {
    const k = (o: object) => isNotesShortcut({ key: "N", code: "KeyN", metaKey: false, ctrlKey: false, shiftKey: true, altKey: true, ...o });
    expect(k({})).toBe(true);
    expect(k({ key: "˜" })).toBe(true); // Mac Option+Shift+N types another character; the physical key counts
    expect(k({ code: "", key: "n" })).toBe(true);
    expect(k({ altKey: false, metaKey: true })).toBe(false);
    expect(k({ altKey: false, ctrlKey: true })).toBe(false);
    expect(k({ shiftKey: false })).toBe(false);
    expect(k({ ctrlKey: true })).toBe(false);
    expect(k({ code: "KeyO", key: "O" })).toBe(false);
  });
  test("keys inside Monaco or xterm are left alone", () => {
    const el = (hit: boolean) => ({ closest: (sel: string) => (hit && sel.includes(".xterm") ? {} : null) });
    const Fake = class {};
    const real = globalThis.Element;
    (globalThis as { Element: unknown }).Element = Fake;
    try {
      expect(inOwnKeys(Object.assign(new Fake(), el(true)) as unknown as EventTarget)).toBe(true);
      expect(inOwnKeys(Object.assign(new Fake(), el(false)) as unknown as EventTarget)).toBe(false);
      expect(inOwnKeys(null)).toBe(false);
    } finally { (globalThis as { Element: unknown }).Element = real; }
  });
  test("pinned notes list first, newest next", () => {
    const n = (id: string, pinned: boolean, updated: string) => ({ id, pinned, updated });
    expect(sortNotes([n("a", false, "2026-01-02"), n("b", true, "2026-01-01"), n("c", false, "2026-01-03")]).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
  test("a note is quoted as its title then its text", () => {
    expect(noteQuoteText(" Plan ", "step one\n")).toBe("Plan\n\nstep one");
    expect(noteQuoteText("", "only body")).toBe("only body");
  });
  test("opening a note with no panel on the page falls back to the full page", () => {
    const sent: PanelRequest[] = [];
    const g = globalThis as unknown as { window: unknown; location: { hash: string }; CustomEvent: unknown };
    // Descriptors, not values: an own `location: undefined` left behind would break later files that render (T-902).
    const saved = (["window", "location", "CustomEvent"] as const).map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
    g.CustomEvent = class { type: string; detail: PanelRequest; constructor(t: string, i: { detail: PanelRequest }) { this.type = t; this.detail = i.detail; } };
    g.window = { dispatchEvent: (e: { type: string; detail: PanelRequest }) => { expect(e.type).toBe(NOTES_PANEL_EVENT); sent.push(e.detail); return true; } };
    g.location = { hash: "" };
    try {
      openNotesPanel("n1");
      expect(sent[0]?.id).toBe("n1");
      expect(g.location.hash).toBe("#/notes?id=n1");
    } finally { for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete (g as Record<string, unknown>)[k]; } }
  });
});

describe("settings choice labels", () => {
  test("name style shows words, other choices stay as stored", () => {
    expect(valueLabel("nameStyle", "en")).toBe("English (default)");
    expect(valueLabel("nameStyle", "id")).toBe("Indonesian");
    expect(valueLabel("terminalInput", "loopback")).toBe("loopback");
  });
});

describe("the Notes panel list (T-563)", () => {
  const NOW = Date.parse("2026-12-19T12:00:00Z");
  const noop = () => undefined;
  const meta = (id: string, o: Partial<NoteMeta> = {}): NoteMeta => ({ id, project: "_global", path: `${id}.md`, title: `Note ${id}`, tags: [], pinned: false, template: "none", created: "2026-12-01T08:00:00Z", updated: "2026-12-01T08:00:00Z", ...o });
  const render = (items: NoteMeta[], o: Partial<Parameters<typeof NotesList>[0]> = {}) => renderToStaticMarkup(createElement(NotesList, {
    items, total: items.length, loading: false, error: null, selectedId: null, query: "", tag: null, now: NOW, onQuery: noop, onTag: noop, onOpen: noop, empty: "None.", ...o,
  }));
  test("pinned first, then Today and Earlier sections, with a 2-line preview", () => {
    const out = render([meta("old"), meta("pin", { pinned: true }), meta("new", { updated: new Date(NOW).toISOString(), excerpt: "the body text" })]);
    const at = (s: string) => out.indexOf(s);
    expect(at('aria-label="Pinned"')).toBeLessThan(at('aria-label="Today"'));
    expect(at('aria-label="Today"')).toBeLessThan(at('aria-label="Earlier"'));
    expect(out).toMatch(/class="line-clamp-2[^"]*">the body text</);
    expect(out).not.toContain(">Created "); // one visible time; Created is only in its tooltip
    expect(out).toContain("\nCreated ");
  });
  test("long lists stop at 20 with Show more", () => {
    const out = render(Array.from({ length: 23 }, (_, i) => meta(`n${String(i).padStart(2, "0")}`)));
    expect(out.match(/<li /g)).toHaveLength(SHOW_MORE_PANEL);
    expect(out).toContain("Show more (3 left)");
  });
  test("rows carry Pin, Copy link and Move to trash only when actions are given; touch screens always see them", () => {
    const actions = { onPin: noop, onCopy: noop, onTrash: noop };
    const out = render([meta("a", { pinned: true })], { actions });
    for (const l of ["Unpin", "Copy link", "Move to trash"]) expect(out).toContain(`aria-label="${l}"`);
    expect(out).toContain('aria-label="Actions for Note a"');
    expect(out).toContain("[@media(hover:none)]:opacity-100");
    expect(out).toContain("sm:group-focus-within:opacity-100");
    expect(render([meta("a")])).not.toContain("Copy link");
  });
  test("tags read as filters: a Filter label, the active one pressed with an ×", () => {
    const out = render([meta("a", { tags: ["work", "home"] })], { tag: "work" });
    expect(out).toContain('aria-label="Filter by tag"');
    expect(out).toContain(">Filter:</span>");
    expect(out).toMatch(/aria-pressed="true"[^>]*title="Clear the #work filter"[^>]*>#work<svg/);
    expect(out).toMatch(/aria-pressed="false"[^>]*>#home<\/button>/);
  });
  test("an empty list is an empty state with its action; the toolbar sits in the search row", () => {
    const out = render([], { empty: { title: "No notes yet", line: "Jot things down.", action: { label: "New note", onClick: noop } }, toolbar: createElement("button", { id: "tb" }, "New note") });
    expect(out).toContain('aria-label="No notes yet"');
    expect(out).toContain("Jot things down.");
    expect(out.indexOf('aria-label="Search notes"')).toBeLessThan(out.indexOf('id="tb"'));
  });
  test("N starts a note only without modifiers", () => {
    const k = (key: string, o: Partial<KeyboardEvent> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });
    expect(isNewNoteKey(k("n"))).toBe(true);
    expect(isNewNoteKey(k("N", { shiftKey: true }))).toBe(false);
    expect(isNewNoteKey(k("n", { metaKey: true }))).toBe(false);
    expect(isNewNoteKey(k("m"))).toBe(false);
  });
});
