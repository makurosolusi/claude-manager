import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Portal } from "../src/web/components/ui/portal.tsx";
import { Tooltip } from "../src/web/components/ui/tooltip.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { Z } from "../src/web/lib/layers.ts";
import { tooltipAt, TOOLTIP_GAP_PX } from "../src/web/lib/tooltip.place.ts";

const WEB = join(import.meta.dir, "..", "src", "web");
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : []));
const rel = (f: string) => f.slice(WEB.length + 1);
/** Inline lists that are not floating menus: the folder browser's tree and the composer's slash, #fb and @ lists. */
// companion.menu.tsx: the radial menu renders inside the companion's root, itself a top-layer popover (companion.layer.tsx COMPANION_ROOT).
const INLINE_LISTS = new Set(["components/workspace.folder.browser.tsx", "components/workspace.slash.tsx", "components/workspace.feedback.menu.tsx", "components/workspace.mention.menu.tsx", "components/companion.menu.tsx"]);
/** Menu bodies in a file of their own: each one's host, and the top-layer element the host draws it in. */
const HOSTED = [
  { body: "components/faces.menu.tsx", host: "pages/faces.page.tsx", inside: /<Popover[^>]*label=[\s\S]*<FaceMenu [\s\S]*<\/Popover>/ },
  { body: "components/command.palette.body.tsx", host: "components/command.palette.tsx", inside: /<dialog[\s>][\s\S]*<PaletteBody [\s\S]*<\/dialog>/ },
];

describe("one layer scale", () => {
  test("no literal z-30/40/50 outside the layer files", () => {
    const hits = sources(WEB).filter((f) => !/layers\.(css|ts)$/.test(f)).filter((f) => /\bz-(30|40|50)\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(hits).toEqual([]);
  });

  test("the scale is defined once, in order, and the classes point at it", () => {
    const css = readFileSync(join(WEB, "layers.css"), "utf8");
    const steps = ["raised", "sticky", "nav", "overlay", "toast"].map((k) => Number(css.match(new RegExp(`--z-${k}: (\\d+)`))?.[1]));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(new Set(steps).size).toBe(5);
    expect(readFileSync(join(WEB, "index.css"), "utf8")).toContain('@import "./layers.css";');
    for (const [k, cls] of Object.entries(Z)) expect(cls as string).toBe(`z-(--z-${k})`);
  });

  test("every menu and listbox sits in the top layer (a popover or a dialog)", () => {
    const loose = sources(join(WEB, "components"))
      .filter((f) => /role="(menu|listbox)"/.test(readFileSync(f, "utf8")))
      .filter((f) => !/popover=|<Popover|Popover\b|<dialog|SidePanel|showModal/.test(readFileSync(f, "utf8")))
      .map(rel)
      .filter((f) => !INLINE_LISTS.has(f) && !HOSTED.some((h) => h.body === f));
    expect(loose).toEqual([]);
    for (const h of HOSTED) expect(readFileSync(join(WEB, h.host), "utf8")).toMatch(h.inside);
  });

  test("Portal renders in place when there is no document (server render)", () => {
    expect(renderToStaticMarkup(createElement(Portal, null, createElement("aside", { id: "x" })))).toBe('<aside id="x"></aside>');
  });
});

describe("tooltip in the top layer", () => {
  const vp = { width: 1280, height: 800 };
  const trigger = { left: 1200, right: 1232, top: 8, bottom: 40 };
  const size = { width: 60, height: 30 };

  test("the bubble is a manual popover, so no page or menu covers it", () => {
    const html = renderToStaticMarkup(createElement(Tooltip, { content: "More", children: createElement("button", null, "x") }));
    expect(html).toContain('popover="manual"');
    expect(html).toContain('role="tooltip"');
  });

  test("below the trigger, right-aligned, inside the viewport", () => {
    expect(tooltipAt(trigger, size, vp, "bottom")).toEqual({ left: 1232 - 60, top: 40 + TOOLTIP_GAP_PX });
  });

  test("top flips below when there is no room above", () => {
    expect(tooltipAt(trigger, size, vp, "top").top).toBe(40 + TOOLTIP_GAP_PX);
    expect(tooltipAt({ ...trigger, top: 400, bottom: 432 }, size, vp, "top").top).toBe(400 - TOOLTIP_GAP_PX - 30);
  });

  test("bottom flips above near the bottom edge; a wide bubble keeps its start 16 px in", () => {
    expect(tooltipAt({ left: 10, right: 40, top: 770, bottom: 790 }, size, vp, "bottom").top).toBe(770 - TOOLTIP_GAP_PX - 30);
    expect(tooltipAt({ left: 0, right: 20, top: 300, bottom: 320 }, { width: 200, height: 30 }, vp, "bottom").left).toBe(16);
  });

  test("right: beside the trigger, vertically centred and clamped", () => {
    expect(tooltipAt({ left: 0, right: 56, top: 100, bottom: 140 }, size, vp, "right")).toEqual({ left: 56 + TOOLTIP_GAP_PX, top: 105 });
    expect(tooltipAt({ left: 0, right: 56, top: 0, bottom: 10 }, size, vp, "right").top).toBe(16);
  });
});

describe("More menu above a full-page view (regression: the empty box on Tasks)", () => {
  const frame = (extra: Partial<Parameters<typeof WorkspaceFrame>[0]>) => renderToStaticMarkup(createElement(WorkspaceFrame, {
    rail: () => null, title: "Tasks", newChatHref: "#/workspace", open: false, setOpen: () => {},
    panel: { node: null, open: false, toggle: () => {} }, children: createElement("main", null, "board"), ...extra,
  }));
  const moreWrapper = (html: string) => html.match(/<span class="([^"]*)"[^>]*aria-describedby="[^"]*"><button[^>]*aria-label="More"/)?.[1] ?? "";

  test("a full view with no chat has a More menu that is not empty, without a chat's entries; Files and tools stays", () => {
    const html = frame({});
    expect(html).toContain('data-more="messages"');
    expect(html).not.toContain("Open technical view");
    expect(html).toContain('aria-label="Files and tools"');
  });

  test("with a chat it stays, so Rename, the technical view and Delete can open", () => {
    const html = frame({ title: "Chat", onRename: () => {}, chat: { details: "#/managers/m1", onDelete: () => {} } });
    expect(moreWrapper(html).split(" ")).not.toContain("md:hidden");
    expect(html).toContain("Open technical view");
  });
});
