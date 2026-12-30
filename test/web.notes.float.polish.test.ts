import { describe, expect, test } from "bun:test";
import { dockWidth, dodgeRect, MIN_H, noteHeading, quoteForChat, SEND_MAX_CHARS, type Rect } from "../src/web/lib/notes.float.ts";
import { keyLabel } from "../src/web/lib/shortcuts.keys.ts";
import { fadeMask, scrollEdges } from "../src/web/lib/scroll.fade.ts";
import { clipSourceLine, clippingBody } from "../src/web/lib/selection.actions.ts";

const VW = 1440, VH = 900;
const composer: Rect = { x: 300, y: 780, w: 840, h: 100 };

describe("floating panel steps off the composer", () => {
  test("a panel over Send moves up above the composer", () => {
    const r = dodgeRect({ x: 1000, y: 400, w: 380, h: 500 }, composer, VW, VH);
    expect(r.y + r.h).toBeLessThanOrEqual(composer.y);
    expect(r.x).toBe(1000);
  });
  test("a panel clear of the composer is left alone", () => {
    const r: Rect = { x: 1000, y: 60, w: 380, h: 500 };
    expect(dodgeRect(r, composer, VW, VH)).toBe(r);
    expect(dodgeRect(r, null, VW, VH)).toBe(r);
  });
  test("with too little room above it shrinks, never below the minimum height", () => {
    const tall: Rect = { x: 1000, y: 100, w: 380, h: 700 };
    const r = dodgeRect(tall, { ...composer, y: 600 }, VW, VH);
    expect(r.y + r.h).toBeLessThanOrEqual(600);
    expect(r.h).toBeGreaterThanOrEqual(MIN_H);
  });
});

describe("docked width and header", () => {
  test("the chat column keeps its minimum beside a docked panel", () => {
    expect(dockWidth(400, VW)).toBe(400);
    expect(dockWidth(1200, 1000)).toBe(640);
  });
  test("the header shows the title, Untitled when blank, Note while loading", () => {
    expect(noteHeading("Plan A")).toBe("Plan A");
    expect(noteHeading("   ")).toBe("Untitled");
    expect(noteHeading(null)).toBe("Note");
  });
  test("the tooltip label follows the platform", () => {
    expect(keyLabel("notes", true)).toBe("⌥⇧N");
    expect(keyLabel("notes", false)).toBe("Alt+Shift+N");
  });
});

describe("Send to chat cap", () => {
  test("a short note is sent whole", () => {
    expect(quoteForChat("T", "body")).toEqual({ text: "T\n\nbody", truncated: false });
  });
  test("a long note is cut at the cap and names the full note", () => {
    const r = quoteForChat("Big", "x".repeat(SEND_MAX_CHARS * 2));
    expect(r.truncated).toBe(true);
    expect(r.text.endsWith("…(truncated, full note: Big)")).toBe(true);
    expect(r.text.length).toBeLessThan(SEND_MAX_CHARS + 60);
    expect(quoteForChat("  ", "y".repeat(SEND_MAX_CHARS + 1)).text).toContain("full note: Untitled");
  });
});

describe("clipping source line", () => {
  const at = new Date(2026, 11, 18, 9, 5);
  test("names the source, project folder and local time", () => {
    expect(clipSourceLine("chat", "/Users/me/proj/app", at)).toBe("_chat · app · 2026-12-18 09:05_");
    expect(clipSourceLine("", "_global", at)).toBe("_page · global · 2026-12-18 09:05_");
  });
  test("each clip carries its line above the quote", () => {
    const line = clipSourceLine("preview", "/p/x", at);
    expect(clippingBody("hello", "old\n", line)).toBe(`old\n\n${line}\n\n> hello\n`);
    expect(clippingBody("hello", undefined, line)).toBe(`${line}\n\n> hello\n`);
  });
});

describe("toolbar scroll fade", () => {
  test("edges follow the scroll position", () => {
    expect(scrollEdges(0, 300, 600)).toEqual({ start: true, end: false });
    expect(scrollEdges(150, 300, 600)).toEqual({ start: false, end: false });
    expect(scrollEdges(300, 300, 600)).toEqual({ start: false, end: true });
  });
  test("no mask when the row fits; a mask when it scrolls", () => {
    expect(fadeMask(scrollEdges(0, 300, 300))).toBeUndefined();
    expect(fadeMask(scrollEdges(0, 300, 600))).toContain("linear-gradient");
  });
});
