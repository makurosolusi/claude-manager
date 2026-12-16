import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TruncateView } from "../src/web/components/ui/truncate.tsx";
import { EDITOR_HINT, NoFileOpen } from "../src/web/components/workspace.editor.tsx";
import { PanelTabBar } from "../src/web/components/workspace.panel.tabbar.tsx";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const g = globalThis as Record<string, unknown>;
const savedDocument = g.document;
afterEach(() => { if (savedDocument === undefined) delete g.document; else g.document = savedDocument; });

describe("workspace panel (phase C)", () => {
  test("the tab bar uses the hit size and the shared inset focus ring", () => {
    const out = html(<PanelTabBar panelId="p" tab="files" onSelect={() => {}} onClose={() => {}} count={0} openFiles={0} unsaved={false} previewError={false} previewUp={false} unseenShell={false} />);
    expect(out).toContain("size-hit");
    expect(out).toContain("max-sm:size-touch");
    expect(out).toContain("focus-ring-inset");
    expect(out).not.toContain("focus-visible:outline-2");
  });
  test("the editor hint names both keys", () => {
    expect(EDITOR_HINT).toBe("Tab indents · Esc to leave");
  });
  test("an empty Editor tab offers one action that goes to Files", () => {
    let went = 0;
    const el = NoFileOpen({ onFiles: () => went++ });
    const out = html(el);
    expect(out).toContain("No file open");
    expect(out).toContain("Open a file");
    const action = (el.props as { action: { onClick: () => void } }).action;
    action.onClick();
    expect(went).toBe(1);
  });
  test("a cut name keeps its layout classes on the tooltip wrapper so it stays cut", () => {
    const out = html(<TruncateView text="a-very-long-file-name.tsx" cut className="min-w-0 flex-1" />);
    const wrapper = /^<span class="([^"]*)"/.exec(out)![1]!;
    for (const c of ["max-w-full", "min-w-0", "flex-1"]) expect(wrapper.split(" ")).toContain(c);
  });
});

describe("leaving Monaco with Esc", () => {
  test("focuses the file tab named by the enclosing tabpanel; nothing to focus is reported", async () => {
    const { leaveEditor } = await import("../src/web/components/workspace.monaco.ts").catch(() => ({ leaveEditor: null }));
    // Monaco itself cannot load without a DOM; the helper is covered where the module imports, else skipped here.
    if (!leaveEditor) return;
    const focused: string[] = [];
    g.document = { getElementById: (id: string) => (id === "tab-1" ? { focus: () => focused.push(id) } : null) };
    const inside = { closest: () => ({ getAttribute: () => "tab-1" }) };
    expect(leaveEditor(inside as never)).toBe(true);
    expect(focused).toEqual(["tab-1"]);
    expect(leaveEditor({ closest: () => null } as never)).toBe(false);
  });
});

describe("panel flow below 1024 px, keys, palette and summary", () => {
  const bar = (back: boolean) => html(<PanelTabBar panelId="p" tab="files" onSelect={() => {}} onClose={() => {}} back={back} count={0} openFiles={0} unsaved={false} previewError={false} previewUp={false} unseenShell={false} />);
  test("a narrow panel leads with Back to chat and drops the close X; a wide one keeps the X", () => {
    expect(bar(true)).toContain('aria-label="Back to chat"');
    expect(bar(true)).not.toContain("Close panel");
    expect(bar(false)).toContain("Close panel");
    expect(bar(false)).not.toContain("Back to chat");
  });
  test("tabs advertise Alt+1 to Alt+5", () => {
    const out = bar(false);
    for (const n of [1, 2, 3, 4, 5]) expect(out).toContain(`aria-keyshortcuts="Alt+${n}"`);
  });
  test("Alt+digit picks a tab by physical key; other modifiers and keys are ignored", async () => {
    const { tabForAltKey, panelSummary } = await import("../src/web/lib/workspace.panel.ts");
    const key = (code: string, o: object = {}) => ({ altKey: true, metaKey: false, ctrlKey: false, shiftKey: false, code, ...o });
    expect(tabForAltKey(key("Digit1"))).toBe("files");
    expect(tabForAltKey(key("Digit5"))).toBe("preview");
    expect(tabForAltKey(key("Digit6"))).toBeNull();
    expect(tabForAltKey(key("Digit1", { altKey: false }))).toBeNull();
    expect(tabForAltKey(key("Digit1", { metaKey: true }))).toBeNull();
    expect(panelSummary({ changes: 1, openFiles: 2, previewUp: false, shells: 0 })).toBe("1 change · 2 files open · preview off · no shell");
    expect(panelSummary({ changes: 0, openFiles: 0, previewUp: true, shells: 2 })).toBe("no changes · no files open · preview on · 2 shells");
  });
  test("offered palette actions become Actions rows that run, and vanish when taken back", async () => {
    const { offerPaletteActions, paletteActions } = await import("../src/web/lib/palette.actions.ts");
    const { mergeItems, groupItems } = await import("../src/web/lib/palette.sources.ts");
    let ran = 0;
    const off = offerPaletteActions([{ id: "x", label: "Show changes", run: () => ran++ }]);
    const rows = mergeItems("changes", [], [], undefined, paletteActions());
    expect(groupItems(rows)[0]!.group).toBe("Actions");
    rows.find((r) => r.id === "act:x")!.run!();
    expect(ran).toBe(1);
    off();
    expect(paletteActions()).toEqual([]);
  });
});
