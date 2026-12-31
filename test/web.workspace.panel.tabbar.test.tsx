import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { PANEL_TABS, PanelTabBar, nextTab } from "../src/web/components/workspace.panel.tabbar.tsx";
import type { PanelTab } from "../src/web/lib/workspace.panel.ts";

// test-only fixture
const bar = (over: Partial<Parameters<typeof PanelTabBar>[0]> = {}) => renderToString(
  <PanelTabBar panelId="p" tab="files" onSelect={() => {}} onClose={() => {}} count={0} openFiles={0} unsaved={false} previewError={false} previewUp={false} unseenShell={false} {...over} />,
);

describe("PanelTabBar", () => {
  test("every tab is an icon with an aria-label and a tooltip of the same name", () => {
    const html = bar();
    for (const t of PANEL_TABS) {
      expect(html).toContain(`aria-label="${t.label}"`);
      expect(html).toMatch(new RegExp(`role="tooltip"[^>]*>${t.label}(<!-- --> <kbd[^>]*>${t.hint?.replace("+", "\\+")}</kbd>)?</span>`));
    }
    expect(html.match(/<svg/g)?.length).toBe(PANEL_TABS.length + 1);
    // no visible text label inside a tab button
    expect(html).not.toMatch(/<\/svg>(Files|Editor|Changes|Terminal|Preview)</);
  });

  test("a tab with a shortcut shows it in the tooltip and as aria-keyshortcuts", () => {
    const html = bar({ tabs: PANEL_TABS.map((t) => (t.id === "files" ? { ...t, hint: "Alt+1" } : t)) });
    expect(html).toContain('aria-keyshortcuts="Alt+1"');
    expect(html).toMatch(/<kbd[^>]*>Alt\+1<\/kbd>/);
  });

  test("the tablist's key handler selects the neighbour tab and ignores other keys", () => {
    const picked: PanelTab[] = [];
    const prevented: string[] = [];
    globalThis.requestAnimationFrame = (() => 0) as never; // test-only: no DOM to focus in
    const el = PanelTabBar({ panelId: "p", tab: "files", onSelect: (t) => picked.push(t), onClose() {}, count: 0, openFiles: 0, unsaved: false, previewError: false, previewUp: false, unseenShell: false }) as ReactElement<{ children: ReactElement<{ onKeyDown: (e: unknown) => void }>[] }>;
    const onKeyDown = el.props.children[1]!.props.onKeyDown;
    onKeyDown({ key: "ArrowRight", preventDefault: () => prevented.push("right") });
    onKeyDown({ key: "ArrowLeft", preventDefault: () => prevented.push("left") });
    onKeyDown({ key: "x", preventDefault: () => prevented.push("x") });
    expect(picked).toEqual(["editor", "preview"]);
    expect(prevented).toEqual(["right", "left"]);
  });

  test("the Changes badge shows the count, 99+ above 99, and nothing at 0", () => {
    expect(bar({ count: 7 })).toMatch(/data-badge="changes"[^>]*>7</);
    expect(bar({ count: 250 })).toMatch(/data-badge="changes"[^>]*>99\+</);
    expect(bar({ count: 0 })).not.toContain("data-badge");
  });

  test("the terminal dot shows with unseen output", () => {
    expect(bar({ unseenShell: true })).toContain('data-marker="activity"');
    expect(bar()).not.toContain('data-marker="activity"');
  });

  test("only the selected tab is in the tab order", () => {
    const html = bar({ tab: "changes" });
    expect(html).toMatch(/id="p-tab-changes"[^>]*aria-selected="true"[^>]*tabindex="0"/);
    expect(html.match(/tabindex="-1"/g)?.length).toBe(PANEL_TABS.length - 1);
  });

  test("the close button sits outside the tablist, after a divider", () => {
    const html = bar();
    const list = html.slice(html.indexOf('role="tablist"'), html.indexOf("data-divider"));
    expect(list).not.toContain("Close panel");
    expect(html.indexOf("data-divider")).toBeLessThan(html.indexOf('aria-label="Close panel"'));
    expect(html).not.toContain('role="tab" aria-label="Close panel"');
  });

  test("what is given to stand before the close button goes between the divider and the X, and only where the X is", () => {
    const given = <button type="button">extra</button>;
    const html = bar({ beforeClose: given });
    expect(html.indexOf("data-divider")).toBeLessThan(html.indexOf(">extra<"));
    expect(html.indexOf(">extra<")).toBeLessThan(html.indexOf('aria-label="Close panel"'));
    expect(bar({ beforeClose: given, back: true })).not.toContain(">extra<");
  });
});

describe("nextTab", () => {
  const order = PANEL_TABS.map((t) => t.id);
  test("ArrowRight and ArrowLeft move one tab and wrap", () => {
    expect(nextTab("ArrowRight", "files")).toBe("editor");
    expect(nextTab("ArrowLeft", "editor")).toBe("files");
    expect(nextTab("ArrowRight", order.at(-1) as PanelTab)).toBe(order[0]!);
    expect(nextTab("ArrowLeft", order[0]!)).toBe(order.at(-1) as PanelTab);
  });
  test("Home and End jump to the ends; other keys do nothing", () => {
    expect(nextTab("Home", "terminal")).toBe(order[0]!);
    expect(nextTab("End", "files")).toBe(order.at(-1) as PanelTab);
    expect(nextTab("a", "files")).toBeNull();
  });
});
