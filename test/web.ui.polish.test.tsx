import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScreenshotEditor, TOOLBAR } from "../src/web/components/screenshot.editor.tsx";
import { BoardPicker } from "../src/web/components/workspace.board.picker.tsx";
import type { Source } from "../src/web/lib/screenshot.render.ts";
import type { ProjectNode } from "../src/web/lib/workspace.sidebar.model.ts";

// Small UI polish from browser QC: the screenshot toolbar surface and the Workspace board's "+" picker at 390 px.

const noop = () => {};

describe("screenshot editor toolbar", () => {
  test("is an opaque themed surface, not translucent white-on-black", () => {
    const html = renderToStaticMarkup(<ScreenshotEditor source={{ width: 40, height: 30 } as Source} onCancel={noop} onSend={noop} />);
    const bar = html.match(/<div data-screenshot-toolbar="" class="([^"]*)"/)?.[1] ?? "";
    expect(bar).toBe(TOOLBAR);
    expect(bar).toContain("bg-card");
    expect(bar).toContain("text-card-foreground");
    expect(bar).not.toMatch(/\/\d+/); // no opacity modifier on the bar
    const toolbar = html.slice(html.indexOf("data-screenshot-toolbar"), html.indexOf("<canvas"));
    expect(toolbar).not.toContain("white/"); // buttons, separators and swatches use theme tokens too
    expect(toolbar).not.toContain("text-black");
  });
});

describe("Workspace board picker", () => {
  const node = (name: string) => ({ root: { id: `/p/${name}`, name, path_display: `~/p/${name}` }, group: null, pinned: false, chats: [], at: null }) as unknown as ProjectNode;

  test("focuses without autoFocus, so opening it does not scroll the board and clip the column", () => {
    const html = renderToStaticMarkup(<BoardPicker tag="a" projects={[node("alpha")]} onPick={noop} onClose={noop} />);
    expect(html).toContain('aria-label="Search projects to add"');
    expect(html).not.toMatch(/autofocus/i);
  });

  test("the board title stays on one line and the empty hint hides while the column's picker is open", async () => {
    // The board renders through a portal (no server render), so its markup is checked in the source.
    const src = await Bun.file(`${import.meta.dir}/../src/web/components/workspace.board.tsx`).text();
    expect(src).toMatch(/<h2 className="[^"]*\bwhitespace-nowrap\b[^"]*"><LayoutGrid [^>]*\/>\{t\.board\}<\/h2>/);
    expect(src).toContain('{ board: "Workspace board",');
    expect(src).toMatch(/<label className="[^"]*\bmin-w-0\b[^"]*"/);
    expect(src).toMatch(/c\.projects\.length === 0 && \(c\.id === null \|\| adding !== c\.id\) && <p/);
  });
});
