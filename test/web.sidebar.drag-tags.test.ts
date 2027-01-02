import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { edgeSpeed, EDGE_ZONE_PX, MAX_SCROLL_PX, scrollerSpeed } from "../src/web/lib/drag.autoscroll.ts";
import { dropOnTag } from "../src/web/components/workspace.projects.tagdrop.tsx";
import { emptySidebar, setGroup, setGroupBg, type Edit, type SidebarDoc } from "../src/web/lib/workspace.sidebar.ops.ts";
import { loadSidebar, parseDoc, saveSidebar, sidebarPath } from "../src/server/workspace.sidebar.store.ts";
import { GROUP_BG_PALETTE, isGroupBg } from "../src/server/workspace.sidebar.types.ts";
import { DOCK_ORDER_KEY, isDefaultOrder, moveCard, orderCards, readOrder, writeOrder } from "../src/web/lib/workspace.dock.order.ts";
import { DOCK_CARD_IDS } from "../src/web/lib/workspace.layout.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

describe("drag auto-scroll speed", () => {
  const Z = EDGE_ZONE_PX;
  test("is 0 in the middle and grows toward each edge", () => {
    expect(edgeSpeed(300, 0, 600)).toBe(0);
    const near = edgeSpeed(Z - 10, 0, 600);
    const nearer = edgeSpeed(Z - 40, 0, 600);
    expect(near).toBeLessThan(0);
    expect(nearer).toBeLessThan(near); // faster upward the closer to the top
    expect(edgeSpeed(600 - Z + 10, 0, 600)).toBeGreaterThan(0);
    expect(edgeSpeed(600 - 5, 0, 600)).toBeGreaterThan(edgeSpeed(600 - Z + 10, 0, 600));
  });
  test("caps at the maximum on and beyond the edge, and the zone boundary is still", () => {
    expect(edgeSpeed(0, 0, 600)).toBe(-MAX_SCROLL_PX);
    expect(edgeSpeed(-50, 0, 600)).toBe(-MAX_SCROLL_PX);
    expect(edgeSpeed(700, 0, 600)).toBe(MAX_SCROLL_PX);
    expect(edgeSpeed(Z, 0, 600)).toBeCloseTo(0);
  });
  test("a short list never overlaps its two zones", () => {
    expect(edgeSpeed(30, 0, 60)).toBe(0); // dead centre
    expect(edgeSpeed(5, 0, 60)).toBeLessThan(0);
  });
  test("clips the list to the window: a list taller than the screen scrolls at the screen edge", () => {
    expect(scrollerSpeed(790, { top: 100, bottom: 2000 }, 800)).toBeGreaterThan(0);
    expect(scrollerSpeed(5, { top: -300, bottom: 500 }, 800)).toBeLessThan(0);
    expect(scrollerSpeed(400, { top: -300, bottom: 2000 }, 800)).toBe(0);
  });
});

describe("drop on a tag card", () => {
  const base = (): SidebarDoc => ({ ...emptySidebar(), groups: [{ id: "g1", name: "on progres", color: "green" }, { id: "g2", name: "Done", color: "blue" }] });
  test("goes through the assign edit (setGroup)", () => {
    const edits: Edit[] = [];
    dropOnTag((e) => edits.push(e), "/p/a", "g2");
    expect(edits).toHaveLength(1);
    expect(edits[0]!(base()).member).toEqual({ "/p/a": "g2" });
  });
  test("Ungrouped (null) clears the membership", () => {
    const doc = setGroup("/p/a", "g1")(base());
    let out = doc;
    dropOnTag((e) => { out = e(doc); }, "/p/a", null);
    expect(out.member).toEqual({});
  });
});

describe("tag background colour", () => {
  const withBg = (bg: unknown) => ({ v: 1, groups: [{ id: "g1", name: "A", color: "blue", ...(bg === undefined ? {} : { bg }) }] });
  test("palette has about ten soft colours, all valid", () => {
    expect(GROUP_BG_PALETTE.length).toBe(10);
    expect(GROUP_BG_PALETTE.every((c) => isGroupBg(c.hex))).toBe(true);
  });
  test("accepts a palette colour or #rrggbb (lower-cased), and none", () => {
    expect(parseDoc(withBg(GROUP_BG_PALETTE[4]!.hex)).groups[0]!.bg).toBe("#bbf7d0");
    expect(parseDoc(withBg("#AABBCC")).groups[0]!.bg).toBe("#aabbcc");
    expect(parseDoc(withBg(undefined)).groups[0]).not.toHaveProperty("bg");
    expect(parseDoc(withBg("")).groups[0]).not.toHaveProperty("bg");
  });
  test("refuses anything else", () => {
    for (const bad of ["red", "#fff", "#12345g", "url(x)", 5, {}]) expect(() => parseDoc(withBg(bad))).toThrow(/bg must be/);
  });
  test("setGroupBg sets and clears; it persists through save and load", () => {
    const d0 = { ...emptySidebar(), groups: [{ id: "g1", name: "A", color: "blue" as const }] };
    const d1 = setGroupBg("g1", "#bbf7d0")(d0);
    expect(d1.groups[0]!.bg).toBe("#bbf7d0");
    expect(setGroupBg("g1", null)(d1).groups[0]).not.toHaveProperty("bg");
    mkdirSync(dirname(sidebarPath()), { recursive: true });
    const { etag } = loadSidebar();
    saveSidebar(d1, etag);
    expect(loadSidebar().doc.groups[0]!.bg).toBe("#bbf7d0");
  });
});

describe("activity panel card order", () => {
  const store = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  const was = g.localStorage;
  const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const withStorage = (fn: () => void) => { g.localStorage = fake; store.clear(); try { fn(); } finally { g.localStorage = was; } };

  test("default order without a saved one", () => withStorage(() => { expect(readOrder()).toEqual([...DOCK_CARD_IDS]); }));
  test("persists a moved order, then reset restores the default and drops the key", () => withStorage(() => {
    const next = moveCard([...DOCK_CARD_IDS], "now", { before: "requests" });
    writeOrder(next);
    expect(store.get(DOCK_ORDER_KEY)).toBe("video,needs,since,connection,machine,now,requests,work,terminal,coming,people,browser,files,notes,telegram,learning");
    expect(readOrder()).toEqual(next);
    writeOrder([...DOCK_CARD_IDS]); // Reset order
    expect(store.has(DOCK_ORDER_KEY)).toBe(false);
    expect(readOrder()).toEqual([...DOCK_CARD_IDS]);
  }));
  test("unknown ids are dropped and a card the saved order lacks appends at the end, what waits on him at the top", () => {
    expect(orderCards(["files", "ghost", "now", "files"])).toEqual(["video", "needs", "since", "connection", "machine", "files", "now", "terminal", "requests", "work", "coming","people", "browser", "notes", "telegram", "learning"]);
    expect(orderCards(["work", "needs"]).slice(1, 5)).toEqual(["requests", "work", "needs", "since"]); // he moved needs: since follows it
    expect(orderCards(["work", "since"]).slice(1, 5)).toEqual(["needs", "requests", "work", "since"]); // he placed since: it stays there
    expect(orderCards(["notes", "now"], ["files", "now", "notes", "work"])).toEqual(["notes", "now", "files", "work"]);
    expect(orderCards(["files", "now"], ["now", "files", "extra"] as never)).toEqual(["files", "now", "extra"] as never);
  });
  test("moveCard steps and drops before/after, clamped at the ends", () => {
    const o = DOCK_CARD_IDS.filter((id) => id !== "video"); // the steps among the cards that are always there
    expect(moveCard(o, "work", -1).slice(0, 5)).toEqual(["needs", "since", "connection", "machine", "work"]);
    expect(moveCard(o, "since", -1)[0]).toBe("since");
    expect(moveCard(o, "needs", -1)).toEqual(o);
    expect(moveCard(o, "learning", 1)).toEqual(o);
    expect(moveCard(o, "now", { after: "files" })).toEqual(["needs", "since", "connection", "machine", "requests", "work", "terminal", "coming", "people", "browser", "files", "now","notes", "telegram", "learning"]);
    expect(isDefaultOrder(moveCard(o, "now", 1))).toBe(false);
  });
});
