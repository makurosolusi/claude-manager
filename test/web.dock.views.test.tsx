import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board } from "../src/board/board.types.ts";
import { askReducer, DeleteFlowView, deleteTitle, setUndoOffer, type ImageDelete } from "../src/web/components/chat.attachments.delete.tsx";
import { ChatAttachments, ConfirmLayer, keepOpen } from "../src/web/components/chat.attachments.list.tsx";
import { Lightbox } from "../src/web/components/chat.lightbox.tsx";
import { ExpandButton, OverlayFrame } from "../src/web/components/dock.expand.tsx";
import { ViewToggle } from "../src/web/components/files.toolbar.tsx";
import { ChatDock, LazyDockCards } from "../src/web/components/workspace.dock.frame.tsx";
import type { DockData } from "../src/web/components/workspace.dock.tsx";
import { loadSession } from "../src/web/lib/api.write.ts";
import { clampDockWidth, DOCK_DEFAULT_PX, DOCK_MAX_PX, DOCK_MIN_PX, DOCK_WIDTH_KEY, dockKeyWidth, dragDockWidth, readDockWidth, saveDockWidth } from "../src/web/lib/dock.width.ts";
import { FILES_DEFAULTS, FILES_VIEW_KEY, gridColumns, readFilesPrefs, writeFilesPrefs } from "../src/web/lib/files.view.ts";
import { claimEscape, layerTakesEscape, lightboxAct, restoreFocus, shownIndex, stepIndex } from "../src/web/lib/lightbox.keys.ts";

// test-only fixtures
const store = new Map<string, string>();
const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
const realFetch = globalThis.fetch;
afterEach(() => { store.clear(); g.localStorage = real; globalThis.fetch = realFetch; setUndoOffer(null); });
const noop = () => {};
const SHA = "c".repeat(64);
const images = [0, 1, 2].map((i) => ({ id: `u${i}:0`, key: SHA, mime: "image/png", label: `shot ${i}.png`, size: 1024 }));
const prefs = { view: "grid" as const, size: "medium" as const, setView: noop, setSize: noop };
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("Files grid columns", () => {
  test("a wider panel fits more columns, always between 2 and 4", () => {
    expect([200, 232, 400, 800].map((w) => gridColumns(w, "small"))).toEqual([2, 3, 4, 4]);
    expect([100, 232, 400, 800].map((w) => gridColumns(w, "medium"))).toEqual([2, 2, 3, 4]);
    expect([0, 232, 400, 800].map((w) => gridColumns(w, "large"))).toEqual([2, 2, 2, 4]);
  });
  test("a larger size never has more columns than a smaller one at the same width", () => {
    for (const w of [0, 150, 232, 320, 480, 640, 1000]) expect(gridColumns(w, "large")).toBeLessThanOrEqual(gridColumns(w, "small"));
  });
});

describe("Files view and size", () => {
  test("they are saved and read back", () => {
    g.localStorage = fake;
    expect(readFilesPrefs()).toEqual(FILES_DEFAULTS);
    writeFilesPrefs({ view: "list", size: "large" });
    expect(store.get(FILES_VIEW_KEY)).toBe('{"view":"list","size":"large"}');
    expect(readFilesPrefs()).toEqual({ view: "list", size: "large" });
  });
  test("junk or a blocked storage falls back to the defaults, field by field", () => {
    g.localStorage = fake;
    store.set(FILES_VIEW_KEY, '{"view":"tiles","size":"small"}');
    expect(readFilesPrefs()).toEqual({ view: "grid", size: "small" });
    store.set(FILES_VIEW_KEY, "not json");
    expect(readFilesPrefs()).toEqual(FILES_DEFAULTS);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readFilesPrefs()).toEqual(FILES_DEFAULTS);
    expect(() => writeFilesPrefs(FILES_DEFAULTS)).not.toThrow();
  });
  test("the header toggle marks the current view and names both", () => {
    const html = renderToStaticMarkup(<ViewToggle view="list" onChange={noop} />);
    expect(html).toMatch(/aria-label="List view" aria-pressed="true"/);
    expect(html).toMatch(/aria-label="Grid view" aria-pressed="false"/);
  });
});

describe("the image viewer keys", () => {
  test("Esc closes, the arrows step, zoom keys map", () => {
    expect([lightboxAct("Escape"), lightboxAct("ArrowLeft"), lightboxAct("ArrowRight"), lightboxAct("+"), lightboxAct("-"), lightboxAct("0")]).toEqual(["close", "prev", "next", "zoomIn", "zoomOut", "fit"]);
    expect(lightboxAct("a")).toBeNull();
  });
  test("previous and next wrap around the list", () => {
    expect(stepIndex(0, -1, 3)).toBe(2);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(1, 1, 3)).toBe(2);
  });
  test("it shows the position, the actions it was given, and arrows only for more than one image", () => {
    const html = renderToStaticMarkup(<Lightbox images={images} start={1} onClose={noop} embedded actions={(im) => <button type="button" aria-label="Show in chat">{im.label}</button>} />);
    expect(html).toContain("2 of 3");
    expect(html).toContain('aria-label="Show in chat"');
    expect(html).toContain('aria-label="Previous image"');
    expect(renderToStaticMarkup(<Lightbox images={images.slice(0, 1)} start={0} onClose={noop} embedded />)).not.toContain("Next image");
  });
});

// The viewer's code and the dock's are downloaded by themselves (chat.lightbox.tsx, workspace.dock.frame.tsx): these expect them on screen at once.
beforeAll(() => Lightbox.preload());
beforeAll(() => LazyDockCards.preload());

describe("Expand", () => {
  test("the button names its panel and its state", () => {
    expect(renderToStaticMarkup(<ExpandButton id="files" title="Files" onClick={noop} />)).toMatch(/aria-label="Expand Files" aria-expanded="false"/);
    expect(renderToStaticMarkup(<ExpandButton id="files" title="Files" expanded onClick={noop} />)).toMatch(/aria-label="Collapse Files" aria-expanded="true"/);
  });
  test("every docked card has one; the drawer has none", () => {
    g.localStorage = fake;
    store.set("cm-workspace-dock-kept", "now,browser,work,files"); // cards the owner turned on stay on screen
    const data: DockData = { run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] }, session: { usedPct: 10, costUsd: 0 }, board: null, onOpenBoard: noop, files: { managerId: "m1", refresh: 0 } };
    const docked = renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }));
    for (const id of ["now", "browser", "work", "files"]) expect(docked).toContain(`id="dock-${id}-expand"`);
    // The button ids end in "-expand"; the Customize button's aria-expanded must not count.
    expect(renderToStaticMarkup(createElement(ChatDock, { docked: false, ...data }))).not.toMatch(/id="dock-[a-z]+-expand"/);
  });
  test("the expanded layer is one dialog, and the viewer inside it is not a second one", () => {
    const html = renderToStaticMarkup(<OverlayFrame id="files" title="Files" onClose={noop}><Lightbox images={images} start={0} onClose={noop} embedded /></OverlayFrame>);
    expect(count(html, 'role="dialog"')).toBe(1);
    expect(html).toContain('aria-label="Files (expanded)"');
    expect(html).toContain('aria-label="Collapse Files"');
    expect(html).toContain("Image viewer: shot 0.png");
  });
  test("the delete confirm inside it is a card, not a dialog on top of the dialog", () => {
    const flow = { ask: { items: [{ uuid: "u1", idx: 0 }], check: { freesBytes: 0, otherChats: 0 } }, busy: false, error: null, cancel: noop, confirm: noop } as unknown as ImageDelete;
    const inline = renderToStaticMarkup(<DeleteFlowView flow={flow} inline />);
    expect(inline).toContain('role="group"');
    expect(inline).not.toMatch(/<dialog[^>]*\sopen/);
    expect(renderToStaticMarkup(<DeleteFlowView flow={flow} />)).not.toContain('role="group"');
  });
  test("a delete in the expanded Files panel still offers Undo, in the layer", async () => {
    globalThis.fetch = (async () => Response.json({ write: true, token: "t" })) as unknown as typeof fetch; // test-only token
    await loadSession();
    setUndoOffer({ text: "Deleted 3 images.", batch: "B7" });
    const html = renderToStaticMarkup(<OverlayFrame id="files" title="Files" onClose={noop}><ChatAttachments managerId="m1" refresh={0} prefs={prefs} /></OverlayFrame>);
    expect(html).toContain("Deleted 3 images.");
    expect(html).toContain(">Undo</button>");
  });
  test("the roomy board shows in the Work layer", () => {
    // test-only board
    const board: Board = { managerId: "m1", at: "2026-12-14T10:00:00Z", now: [], steps: [{ id: "T-1", text: "ship it", state: "doing" }], debt: [], card: null };
    const data: DockData = { run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] }, session: { usedPct: 10, costUsd: 0 }, board, onOpenBoard: noop };
    expect(renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }))).toContain('id="dock-work-expand"');
  });
});

describe("delete and the viewer stay on the right image", () => {
  const ask = (target: string) => ({ items: [{ uuid: target, idx: 0 }], check: { deleted: 1, batch: null, freesBytes: 0, otherChats: 0 }, target });
  test("a new request clears an earlier confirm, so one that ends in nothing or a failure cannot delete the old image", () => {
    const open = askReducer(null, { type: "set", ask: ask("a.png") });
    expect(open?.target).toBe("a.png");
    expect(askReducer(open, { type: "clear" })).toBeNull();
    expect(askReducer(open, { type: "set", ask: ask("b.png") })?.target).toBe("b.png");
  });
  test("the confirm names what it deletes", () => {
    expect(deleteTitle(1, "report.png")).toBe('Delete "report.png"?');
    expect(deleteTitle(3, "report.png")).toBe('Delete 3 images, starting with "report.png"?');
    const flow = { ask: ask("report.png"), busy: false, error: null, cancel: noop, confirm: noop } as unknown as ImageDelete;
    expect(renderToStaticMarkup(<DeleteFlowView flow={flow} inline />)).toContain("Delete &quot;report.png&quot;?");
  });
  test("the viewer follows the image by id: a longer list keeps it, a removed one gives the neighbour, an empty list closes", () => {
    expect(shownIndex(["a", "b", "c"], "b", 1)).toBe(1);
    expect(shownIndex(["new", "a", "b", "c"], "b", 1)).toBe(2);
    expect(shownIndex(["a", "c"], "b", 1)).toBe(1);
    expect(shownIndex(["a", "b"], "c", 2)).toBe(1);
    expect(shownIndex(["x"], "gone", 5)).toBe(0);
    expect(shownIndex([], "a", 0)).toBeNull();
  });
  test("an image list the viewer was opened on and then lost renders no viewer, never an undefined image", () => {
    expect(renderToStaticMarkup(<Lightbox images={[]} start={0} onClose={noop} embedded />)).toBe("");
    const html = renderToStaticMarkup(<Lightbox images={[{ ...images[0]!, id: "x" }, { ...images[1]!, id: "y" }]} start={5} onClose={noop} embedded />);
    expect(html).not.toContain("undefined");
  });
  test("the last delete's Undo stays above the inline confirm", async () => {
    globalThis.fetch = (async () => Response.json({ write: true, token: "t" })) as unknown as typeof fetch; // test-only token
    await loadSession();
    setUndoOffer({ text: "Deleted 2 images.", batch: "B8" });
    const flow = { ask: ask("report.png"), busy: false, error: null, cancel: noop, confirm: noop } as unknown as ImageDelete;
    const html = renderToStaticMarkup(<ConfirmLayer flow={flow} />);
    expect(html).toContain(">Undo</button>");
    expect(html).toContain('role="group"');
    expect(html.indexOf("Undo")).toBeLessThan(html.indexOf('role="group"'));
  });
  test("the viewer's open key is dropped once nothing is left to show, so it cannot reopen by itself", () => {
    expect(keepOpen("u1:0", ["u1:0", "u2:0"])).toBe("u1:0");
    expect(keepOpen("u1:0", [])).toBeNull();
    expect(keepOpen(null, ["u1:0"])).toBeNull();
  });
  test("Esc goes to the open confirm first; the layer closes on the next one", () => {
    let cancelled = 0;
    const esc = () => ({ key: "Escape", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation: noop });
    const first = esc();
    expect(claimEscape(first, () => cancelled++)).toBe(true);
    expect(cancelled).toBe(1);
    expect(layerTakesEscape(first)).toBe(false);
    expect(layerTakesEscape(esc())).toBe(true);
    expect(claimEscape({ ...esc(), key: "a" }, () => cancelled++)).toBe(false);
  });
  test("focus returns to the opening thumbnail, else to the layer, and never steals it from another control", () => {
    const thumb = { focus: () => { focused.push("thumb"); } };
    const collapse = { focus: () => { focused.push("collapse"); } };
    const focused: string[] = [];
    const doc = (active: unknown, hasThumb: boolean) => ({ body: "body", activeElement: active, querySelector: (s: string) => (s.includes("data-file-key") ? (hasThumb ? thumb : null) : collapse) }) as unknown as Parameters<typeof restoreFocus>[1];
    restoreFocus("u1:0", doc("body", true));
    restoreFocus("u1:0", doc("body", false));
    restoreFocus("u1:0", doc({}, true));
    expect(focused).toEqual(["thumb", "collapse"]);
  });
});

describe("the dock's width", () => {
  test("it stays between the minimum and the maximum, and within 45 % of a narrow window", () => {
    expect(clampDockWidth(10, 2000)).toBe(DOCK_MIN_PX);
    expect(clampDockWidth(5000, 2000)).toBe(DOCK_MAX_PX);
    expect(clampDockWidth(400, 2000)).toBe(400);
    expect(clampDockWidth(600, 1000)).toBe(450);
    expect(clampDockWidth(600, 300)).toBe(DOCK_MIN_PX);
    expect(clampDockWidth(Number.NaN, 2000)).toBe(DOCK_DEFAULT_PX);
  });
  test("it is saved and read back; junk or a blocked storage gives the default", () => {
    g.localStorage = fake;
    expect(readDockWidth()).toBe(DOCK_DEFAULT_PX);
    saveDockWidth(420);
    expect(store.get(DOCK_WIDTH_KEY)).toBe("420");
    expect(readDockWidth()).toBe(420);
    store.set(DOCK_WIDTH_KEY, "wide");
    expect(readDockWidth()).toBe(DOCK_DEFAULT_PX);
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readDockWidth()).toBe(DOCK_DEFAULT_PX);
    expect(() => saveDockWidth(300)).not.toThrow();
  });
  test("keys: left widens, right narrows, Home and End go to the limits; dragging left widens", () => {
    expect(dockKeyWidth("ArrowLeft", 300)).toBe(316);
    expect(dockKeyWidth("ArrowRight", 300)).toBe(284);
    expect(clampDockWidth(dockKeyWidth("Home", 300)!, 2000)).toBe(DOCK_MIN_PX);
    expect(clampDockWidth(dockKeyWidth("End", 300)!, 2000)).toBe(DOCK_MAX_PX);
    expect(dockKeyWidth("a", 300)).toBeNull();
    expect(dragDockWidth(300, 1000, 900)).toBe(400);
    expect(dragDockWidth(300, 1000, 1100)).toBe(200);
  });
  test("the docked dock starts at the saved width, clamped; the handle is a labelled separator", () => {
    g.localStorage = fake;
    saveDockWidth(9999);
    const data: DockData = { run: { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "done", label: "Done", bots: [], shells: [], shellInfos: [] }, session: { usedPct: 10, costUsd: 0 }, board: null, onOpenBoard: noop };
    const html = renderToStaticMarkup(createElement(ChatDock, { docked: true, ...data }));
    expect(html).toContain(`width:${DOCK_MAX_PX}px`);
    expect(html).toMatch(/role="separator"[^>]*aria-label="Resize dock"/);
    expect(renderToStaticMarkup(createElement(ChatDock, { docked: false, ...data }))).not.toContain("separator");
  });
});
