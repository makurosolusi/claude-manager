import { describe, expect, jest, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pausableTimer } from "../src/web/components/notice.bar.tsx";
import { Panel } from "../src/web/components/panel.tsx";
import { ACTION_TOAST_MS, Toast } from "../src/web/components/toaster.tsx";
import { armUpdateToast, UPDATE_TOAST_MS } from "../src/web/components/whatsnew.toast.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";

const noop = () => {};
const html = (el: ReactElement) => renderToStaticMarkup(el);
type El = ReactElement<{ children?: unknown; onClick?: () => void; autoDismissMs?: number }>;

/** The NoticeBar element inside a Toast (Toast has no hooks, so it can be called directly). */
const bar = (t: ReactElement) => (((t as El).props.children as El[])[1]) as El;

describe("Toast action", () => {
  test("renders the action button after the text", () => {
    const out = html(<Toast tone="success" onClose={noop} action={{ label: "Undo", onClick: noop }}>Deleted</Toast>);
    expect(out).toMatch(/Deleted<button type="button"[^>]*>Undo<\/button>/);
  });
  test("clicking it runs the action, then closes the toast", () => {
    const calls: string[] = [];
    const t = Toast({ tone: "info", onClose: () => calls.push("close"), action: { label: "Undo", onClick: () => calls.push("undo") }, children: "Moved" });
    const button = (bar(t).props.children as El[])[1]!;
    button.props.onClick!();
    expect(calls).toEqual(["undo", "close"]);
  });
  test("a toast with an action lasts ACTION_TOAST_MS (8 s) unless told otherwise; one without keeps its tone default", () => {
    expect(ACTION_TOAST_MS).toBe(8000);
    const withAction = Toast({ tone: "danger", onClose: noop, action: { label: "Undo", onClick: noop }, children: "x" });
    expect(bar(withAction).props.autoDismissMs).toBe(8000);
    const custom = Toast({ tone: "danger", onClose: noop, autoDismissMs: 0, action: { label: "Undo", onClick: noop }, children: "x" });
    expect(bar(custom).props.autoDismissMs).toBe(0);
    expect(bar(Toast({ tone: "danger", onClose: noop, children: "x" })).props.autoDismissMs).toBeUndefined();
  });
});

describe("NoticeBar pause on hover or focus", () => {
  test("paused time does not count; the rest of the delay runs after resume", () => {
    jest.useFakeTimers();
    try {
      let t = 0;
      let done = 0;
      const timer = pausableTimer(8000, () => done++, () => t);
      jest.advanceTimersByTime(3000); t = 3000;
      timer.pause();
      jest.advanceTimersByTime(60_000); t = 63_000; // hovered for a minute
      expect(done).toBe(0);
      timer.resume();
      timer.resume(); // a second resume (focus after hover) does not start a second timer
      jest.advanceTimersByTime(4999);
      expect(done).toBe(0);
      jest.advanceTimersByTime(1);
      expect(done).toBe(1);
      timer.cancel();
    } finally { jest.useRealTimers(); }
  });
  test("cancel stops it for good; the bar wires hover and focus to the timer", async () => {
    jest.useFakeTimers();
    try {
      let done = 0;
      pausableTimer(100, () => done++).cancel();
      jest.advanceTimersByTime(1000);
      expect(done).toBe(0);
    } finally { jest.useRealTimers(); }
    const source = await Bun.file(new URL("../src/web/components/notice.bar.tsx", import.meta.url)).text();
    for (const h of ["onMouseEnter", "onMouseLeave", "onFocus", "onBlur"]) expect(source).toContain(h);
  });
});

describe("composer label", () => {
  test("its aria-label is its placeholder (D15)", () => {
    const out = html(<WorkspaceComposer onSend={noop} working={false} onStop={noop} onNewChat={noop} meta={EMPTY_META} attach={{ items: [], add: async () => {}, remove: noop } as never} placeholder="Reply to Claude" />);
    expect(out).toContain('aria-label="Reply to Claude"');
    expect(out).toContain('placeholder="Reply to Claude"');
  });
});

describe("update toast", () => {
  test("closes after 10 s, and only calls onClose: the What's new dot (marking seen) is not touched", async () => {
    expect(UPDATE_TOAST_MS).toBe(10_000);
    jest.useFakeTimers();
    try {
      let closed = 0;
      const handlers = new Map<string, unknown>();
      armUpdateToast(() => closed++, { addEventListener: (k: string, h: unknown) => handlers.set(k, h), removeEventListener: noop } as never);
      jest.advanceTimersByTime(UPDATE_TOAST_MS - 1);
      expect(closed).toBe(0);
      jest.advanceTimersByTime(1);
      expect(closed).toBe(1);
    } finally { jest.useRealTimers(); }
    const source = await Bun.file(new URL("../src/web/components/whatsnew.toast.tsx", import.meta.url)).text();
    expect(source).not.toContain("markAllSeen");
  });
});

describe("Panel", () => {
  test("uses the gutter padding token", () => {
    expect(html(<Panel title="Spend">x</Panel>)).toContain("p-gutter");
  });
  test("stickyHead pins the title row below the sticky layer; off by default", () => {
    const plain = html(<Panel title="Spend">x</Panel>);
    expect(plain).not.toContain("sticky");
    const pinned = html(<Panel title="Spend" stickyHead>x</Panel>);
    expect(pinned).toMatch(/<div class="[^"]*sticky top-0 z-\(--z-sticky\)[^"]*bg-card[^"]*"><h2/);
  });
});
