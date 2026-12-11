import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JumpToLatest } from "../src/web/components/scroll.pane.tsx";
import { AT_BOTTOM_PX, isAtBottom, isJumpKey, unseenAfter } from "../src/web/lib/stick.bottom.ts";

const key = (k: string, over: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented", boolean>> = {}) =>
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
  const page = { tagName: "DIV" };
  test("End, Cmd+Down and Ctrl+End jump outside a field", () => {
    expect(isJumpKey(key("End"), page)).toBe(true);
    expect(isJumpKey(key("ArrowDown", { metaKey: true }), page)).toBe(true);
    expect(isJumpKey(key("End", { ctrlKey: true }), page)).toBe(true);
  });
  test("plain Down, Shift/Alt combos and handled keys do not", () => {
    expect(isJumpKey(key("ArrowDown"), page)).toBe(false);
    expect(isJumpKey(key("End", { shiftKey: true }), page)).toBe(false);
    expect(isJumpKey(key("End", { altKey: true }), page)).toBe(false);
    expect(isJumpKey(key("End", { defaultPrevented: true }), page)).toBe(false);
  });
  test("never fires inside input, textarea, select or contenteditable", () => {
    for (const t of [{ tagName: "TEXTAREA" }, { tagName: "input" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
      expect(isJumpKey(key("End"), t)).toBe(false);
    }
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
