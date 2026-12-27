import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatFlex, clampPanelWidth, maxedWidth, PANEL_DEFAULT_PX, PANEL_MIN_PX, PANEL_WIDTH_KEY, PanelSplit, sharedRoom } from "../src/web/components/workspace.split.tsx";
import { TASKS_DEFAULT_PX, TASKS_WIDTH_KEY } from "../src/web/components/tasks.panel.tsx";
import { CHAT_COLUMN_ID } from "../src/web/lib/workspace.mention.ts";

type El = { id: string; offsetWidth: number; position?: string };
const el = (offsetWidth: number, id = "", position = "static"): El => ({ id, offsetWidth, position });
const styles = (pad = "0px") => (x: never) => ({ position: (x as El).position, paddingLeft: "0px", paddingRight: pad });
const panel = el(984);
/** The workspace row at 1440 px: skip link, projects list, a drawer out of the flow, the chat, the panel. */
const row = (list: number) => ({ clientWidth: 1384, children: [el(1, "", "absolute"), el(list), el(300, "", "fixed"), el(100, CHAT_COLUMN_ID), panel] });

describe("the room the chat and the panel share", () => {
  test("is the row without the projects list", () => {
    expect(sharedRoom(row(300), panel, styles())).toBe(1084);
    expect(sharedRoom(row(0), panel, styles())).toBe(1384);
  });
  test("leaves out the row's padding (the docked notes)", () => {
    expect(sharedRoom(row(300), panel, styles("200px"))).toBe(884);
  });
  test("dragged fully left, the chat keeps 400 px with the list open or closed", () => {
    for (const [list, width] of [[300, 684], [0, 984]] as const) {
      const room = sharedRoom(row(list), panel, styles());
      expect(clampPanelWidth(Infinity, room)).toBe(width);
      expect(room - width).toBe(400);
    }
  });
  test("too narrow for both: the panel holds its minimum", () => {
    expect(clampPanelWidth(Infinity, 600)).toBe(PANEL_MIN_PX);
    expect(clampPanelWidth(PANEL_DEFAULT_PX, 600)).toBe(PANEL_MIN_PX);
  });
});

describe("what the browser's layout is told", () => {
  const realStorage = globalThis.localStorage;
  afterEach(() => { globalThis.localStorage = realStorage; });
  const render = (saved: Record<string, string>, props: Record<string, unknown> = {}) => {
    globalThis.localStorage = { getItem: (k: string) => saved[k] ?? null } as Storage;
    return renderToStaticMarkup(createElement(PanelSplit, { wide: true, open: true, ...props, children: null }));
  };

  // With flex-basis left at auto, the width is the basis the layout shrinks from.
  test("a saved width may shrink, it is never fixed", () => {
    const html = render({ [PANEL_WIDTH_KEY]: "984" });
    expect(html).toContain('style="width:984px"');
    expect(html).toContain("min-w-80 grow-0 shrink-10000");
    expect(html).not.toContain("flex-none");
  });
  test("a missing, broken or zero saved width gives the default", () => {
    for (const saved of [{}, { [PANEL_WIDTH_KEY]: "wide" }, { [PANEL_WIDTH_KEY]: "0" }] as Record<string, string>[]) {
      expect(render(saved)).toContain(`width:${PANEL_DEFAULT_PX}px`);
    }
  });
  test("the Tasks panel has the same limits and its own width", () => {
    const html = render({ [TASKS_WIDTH_KEY]: "700", [PANEL_WIDTH_KEY]: "984" }, { widthKey: TASKS_WIDTH_KEY, defaultWidth: TASKS_DEFAULT_PX });
    expect(html).toContain("width:700px");
    expect(html).toContain("min-w-80 grow-0 shrink-10000");
  });
  test("maximized asks for all but the chat's 320 px; minimized is a fixed 40 px", () => {
    expect(render({}, { max: true })).toContain(`width:${maxedWidth()}`);
    const slim = render({}, { min: true });
    expect(slim).toContain("width:40px");
    expect(slim).toContain("min-w-0 flex-none");
  });
  test("below the wide size the panel is left alone", () => {
    const html = render({}, { wide: false });
    expect(html).toContain('class="contents"');
    expect(html).not.toContain("style=");
  });
  test("the chat has a least width only beside a panel", () => {
    expect(chatFlex(false, false)).toBe("flex-1");
    expect(chatFlex(true, false)).toBe("flex-[1_1_25rem]");
    expect(chatFlex(true, true)).toBe("flex-[1_1_20rem]");
  });
});
