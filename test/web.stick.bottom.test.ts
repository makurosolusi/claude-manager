import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JumpToLatest } from "../src/web/components/scroll.pane.tsx";
import { AT_BOTTOM_PX, isAtBottom, isJumpKey, jumpStoppedShort, nextStick, unseenAfter } from "../src/web/lib/stick.bottom.ts";

const key = (k: string, over: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing", boolean>> = {}) =>
  ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe("isAtBottom", () => {
  test("is true at the end and within the threshold", () => {
    expect(isAtBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(isAtBottom({ scrollHeight: 1000, scrollTop: 600 - AT_BOTTOM_PX + 1, clientHeight: 400 })).toBe(true);
  });
  test("is false once scrolled up past the threshold", () => {
    expect(isAtBottom({ scrollHeight: 1000, scrollTop: 600 - AT_BOTTOM_PX, clientHeight: 400 })).toBe(false);
    expect(isAtBottom({ scrollHeight: 5000, scrollTop: 0, clientHeight: 400 })).toBe(false);
  });
});

describe("unseenAfter", () => {
  test("counts messages appended while away from the bottom", () => {
    expect(unseenAfter(0, 10, 12, false)).toBe(2);
    expect(unseenAfter(2, 12, 13, false)).toBe(3);
  });
  test("stays zero at the bottom and resets on a shorter list", () => {
    expect(unseenAfter(0, 10, 12, true)).toBe(0);
    expect(unseenAfter(4, 12, 3, false)).toBe(0);
  });
});

describe("isJumpKey", () => {
  const inPane = { tagName: "DIV" };
  const widget = { tagName: "DIV", closest: (sel: string) => (sel.includes("listbox") ? {} : null) };
  const inDialog = { tagName: "BUTTON", closest: (sel: string) => (sel.includes("dialog") ? {} : null) };
  const outside = { tagName: "BUTTON" };
  const pane = { contains: (n: unknown) => n === inPane || n === widget || n === inDialog };
  test("End, Cmd+Down and Ctrl+End jump from the page or inside the pane", () => {
    for (const t of [inPane, { tagName: "BODY" }, null]) {
      expect(isJumpKey(key("End"), t, pane)).toBe(true);
      expect(isJumpKey(key("ArrowDown", { metaKey: true }), t, pane)).toBe(true);
      expect(isJumpKey(key("End", { ctrlKey: true }), t, pane)).toBe(true);
    }
  });
  test("plain Down, Shift/Alt combos, handled keys and IME composing do not", () => {
    expect(isJumpKey(key("ArrowDown"), inPane, pane)).toBe(false);
    expect(isJumpKey(key("End", { shiftKey: true }), inPane, pane)).toBe(false);
    expect(isJumpKey(key("End", { altKey: true }), inPane, pane)).toBe(false);
    expect(isJumpKey(key("End", { defaultPrevented: true }), inPane, pane)).toBe(false);
    expect(isJumpKey(key("End", { isComposing: true }), inPane, pane)).toBe(false);
  });
  test("never fires inside input, textarea, select or contenteditable", () => {
    for (const t of [{ tagName: "TEXTAREA" }, { tagName: "input" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
      expect(isJumpKey(key("End"), t, pane)).toBe(false);
    }
  });
  test("ignores targets outside the pane, in a dialog, or in a widget that owns those keys", () => {
    expect(isJumpKey(key("End"), outside, pane)).toBe(false);
    expect(isJumpKey(key("End"), inDialog, pane)).toBe(false);
    expect(isJumpKey(key("End"), widget, pane)).toBe(false);
  });
});

describe("nextStick", () => {
  const at = (top: number) => ({ scrollHeight: 4000, scrollTop: top, clientHeight: 400 });
  test("without a jump it follows the position", () => {
    expect(nextStick(at(3600), false)).toEqual({ atBottom: true, jumping: false });
    expect(nextStick(at(100), false)).toEqual({ atBottom: false, jumping: false });
  });
  test("during a jump in-between positions still count as at the bottom; it ends only at the true end", () => {
    expect(nextStick(at(100), true)).toEqual({ atBottom: true, jumping: true });
    expect(nextStick(at(3590), true)).toEqual({ atBottom: true, jumping: true });
    expect(nextStick(at(3599), true)).toEqual({ atBottom: true, jumping: false });
  });
  test("a jump that ended 810px short must be finished; one that arrived, or no jump, must not", () => {
    expect(jumpStoppedShort(at(2790), true)).toBe(true);
    expect(jumpStoppedShort(at(3599), true)).toBe(false);
    expect(jumpStoppedShort(at(2790), false)).toBe(false);
  });
  test("a shrink that brings the end into view reads as at the bottom again", () => {
    expect(nextStick({ scrollHeight: 4000, scrollTop: 3000, clientHeight: 400 }, false).atBottom).toBe(false);
    expect(nextStick({ scrollHeight: 3420, scrollTop: 3000, clientHeight: 400 }, false).atBottom).toBe(true);
  });
});

describe("JumpToLatest", () => {
  const html = (unseen: number) => renderToStaticMarkup(createElement(JumpToLatest, { onJump: () => {}, unseen }));
  test("is a labelled button, with the new count when there is one", () => {
    expect(html(0)).toContain('aria-label="Jump to latest"');
    const n = html(3);
    expect(n).toContain('aria-label="Jump to latest (3 new)"');
    expect(n).toContain(">3<");
  });
});
