import { describe, expect, jest, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pausableTimer } from "../src/web/components/notice.bar.tsx";
import { Panel } from "../src/web/components/panel.tsx";
import { ACTION_TOAST_MS, placeRegion, raiseRegion, SLOT_CLASSES, Toast, TOASTER_REGION } from "../src/web/components/toaster.tsx";
import { armUpdateToast, UPDATE_TOAST_MS } from "../src/web/components/whatsnew.toast.tsx";
import { PanelToast } from "../src/web/components/workspace.panel.ui.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";

const noop = () => {};
const html = (el: ReactElement) => renderToStaticMarkup(el);
type El = ReactElement<{ children?: unknown; onClick?: () => void; autoDismissMs?: number }>;

/** The NoticeBar element inside a Toast (Toast has no hooks, so it can be called directly). */
const bar = (t: ReactElement) => (t as El).props.children as El;

describe("Toast action", () => {
  test("renders the action button after the text", () => {
    const out = html(<Toast tone="success" onClose={noop} action={{ label: "Undo", onClick: noop }}>Deleted</Toast>);
    expect(out).toMatch(/Deleted<button [^>]*data-variant="outline" data-size="xs"[^>]*>Undo<\/button>/);
  });
  test("clicking it closes the toast, then runs the action: a notice the action shows stays", () => {
    /** One notice slot, as the callers keep it: returns what is in it after the click. */
    const click = (action: (show: (text: string) => void) => void) => {
      let slot: string | null = "Moved";
      const show = (text: string | null) => { slot = text; };
      const t = Toast({ tone: "info", onClose: () => show(null), action: { label: "Undo", onClick: () => action(show) }, children: slot });
      (bar(t).props.children as El[])[1]!.props.onClick!();
      return slot as string | null;
    };
    expect(click((show) => show("Undone"))).toBe("Undone");
    expect(click(() => {})).toBeNull();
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

describe("one place for every notice", () => {
  test("the top right corner under the header, full width on phones; no page or message box moves it", async () => {
    for (const c of ["top-[calc(3rem+env(safe-area-inset-top))]", "bottom-auto", "left-0", "right-0", "sm:right-0", "sm:left-auto", "pointer-events-none"]) expect(TOASTER_REGION.split(" ")).toContain(c);
    // Room for the cards' shadow inside the scrolling region; the cards stay 1rem from the right and 24rem wide (phones: 0.5rem).
    for (const c of ["px-2", "pt-2", "pb-6", "sm:pr-4", "sm:w-[25.5rem]"]) expect(TOASTER_REGION.split(" ")).toContain(c);
    expect(await Bun.file(new URL("../src/web/components/toaster.tsx", import.meta.url)).text()).not.toContain("data-composer-stack");
  });
  test("newest toast on top, at most three boxes, the drive plan card never hidden", () => {
    expect(SLOT_CLASSES.toasts).toContain("flex-col-reverse");
    const rules = SLOT_CLASSES.toasts.split(" ");
    expect(rules).toContain("[&>*:nth-last-child(n+4):not([role=alertdialog])]:hidden");
    expect(rules).toContain("max-sm:[&>*:nth-last-child(n+3):not([role=alertdialog])]:hidden"); // a phone: two
    expect(rules).toContain("[[data-slot=messages]:not(:empty)+&>*:nth-last-child(n+2):not([role=alertdialog])]:hidden"); // beside message cards: one
  });

  /** A page with a body and at most one open modal dialog, for the shared element to move between. */
  function page() {
    const g = globalThis as unknown as { document?: unknown };
    const had = g.document;
    const calls: string[] = [];
    const doc = { body: {} as object, dialogs: [] as object[], activeElement: null as unknown, querySelectorAll: () => doc.dialogs };
    const el = { parentElement: null as unknown, contains: (x: unknown) => x === reply, matches: () => true, hidePopover() {}, showPopover: () => void calls.push("show") };
    const home = (name: string) => {
      const node = { append: () => { calls.push(`to ${name}`); el.parentElement = node; doc.activeElement = null; } };
      return node;
    };
    const reply = { focus: () => { doc.activeElement = reply; } };
    const dialog = home("dialog");
    doc.body = home("body");
    el.parentElement = doc.body;
    g.document = doc;
    return { doc, dialog, el: el as unknown as HTMLElement, reply, calls, restore: () => { g.document = had; } };
  }

  test("into an open modal dialog, and back into the body once it is gone", () => {
    const p = page();
    try {
      p.doc.dialogs = [p.dialog];
      placeRegion(p.el, false);
      expect(p.calls).toEqual(["to dialog", "show"]);
      p.doc.dialogs = [];
      placeRegion(p.el, false);
      expect(p.calls.slice(2)).toEqual(["to body", "show"]);
    } finally { p.restore(); }
  });
  test("typing in a card's reply box keeps the focus through a new toast and a move", () => {
    const p = page();
    try {
      p.reply.focus();
      raiseRegion(p.el);
      expect(p.doc.activeElement).toBe(p.reply);
      p.calls.length = 0;
      placeRegion(p.el, true); // nothing to move: left alone while he types
      expect(p.calls).toEqual([]);
      p.doc.dialogs = [p.dialog];
      placeRegion(p.el, false);
      expect(p.doc.activeElement).toBe(p.reply);
    } finally { p.restore(); }
  });
});

describe("one look", () => {
  test.each(["success", "info", "warning", "danger"] as const)("%s: card colours and text, the tone only in one icon", (tone) => {
    const out = html(<Toast tone={tone} onClose={noop}>Saved</Toast>);
    expect(out).toContain("rounded-xl border bg-card p-3 text-card-foreground shadow-lg");
    expect(out.match(new RegExp(`text-tone-${tone}-fg`, "g"))).toHaveLength(1);
    expect(out).not.toContain(`bg-tone-${tone}`);
    expect(out.match(/<svg/g)).toHaveLength(2); // the tone's icon and the ×
    expect(out).toContain(`role="${tone === "danger" ? "alert" : "status"}"`);
    expect(out).toContain('<span aria-hidden="true" class="flex size-6 shrink-0 items-center justify-center"><svg');
  });
  test("a long word wraps and the × stays; empty text is fine", () => {
    const out = html(<Toast tone="info" onClose={noop}>{"x".repeat(500)}</Toast>);
    expect(out).toContain("min-w-0 flex-1 pt-0.5 [overflow-wrap:anywhere]");
    expect(out).toContain('aria-label="Dismiss notice"');
    expect(html(<Toast tone="info" onClose={noop}>{""}</Toast>)).toContain('role="status"');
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

describe("buttons in a floating notice", () => {
  const one = { label: "Undo", onClick: noop };

  test("two actions stand in one wrapping row, none underlined", () => {
    const out = html(<PanelToast text="Moved" action={one} also={{ label: "Open", onClick: noop }} onClose={noop} />);
    expect(out).toMatch(/<div class="mt-2 flex flex-wrap gap-2"><button[^>]*>Undo<\/button><button[^>]*>Open<\/button><\/div>/);
    expect(out).not.toContain("underline");
  });

  test("one action is the toast's own, and a problem still stays until closed", () => {
    const toast = PanelToast({ text: "Failed", tone: "danger", action: one, onClose: noop }) as ReactElement<{ action?: unknown; autoDismissMs?: number }>;
    expect(toast.props.action).toBe(one);
    expect(toast.props.autoDismissMs).toBe(0);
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
