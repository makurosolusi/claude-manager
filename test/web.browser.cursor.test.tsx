import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GatePromptView, ManagerCursorView } from "../src/web/components/browser.hands.tsx";
import { cursorFresh, cursorSpot, CURSOR_SHOW_MS, gateQuestion, isPointClick, pointedLine, postGate } from "../src/web/lib/browser.hands.ts";

const frame = { w: 1280, h: 800 };

/** The onClick of every button in an element tree, in order. */
function clicksIn(node: ReactNode): (() => void)[] {
  if (Array.isArray(node)) return node.flatMap(clicksIn);
  if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return [];
  return [...(node.props.onClick ? [node.props.onClick] : []), ...clicksIn(node.props.children)];
}

describe("manager cursor box mapping", () => {
  test("the element centre is scaled from page pixels to the canvas as drawn, relative to the overlay", () => {
    // Canvas drawn at half size, 40 px right and 10 px down inside the overlay box.
    const spot = cursorSpot({ x: 100, y: 200, w: 60, h: 20 }, frame, { left: 140, top: 60, width: 640, height: 400 }, { left: 100, top: 50 });
    expect(spot).toEqual({ x: 40 + 65, y: 10 + 105, ring: { left: 40 + 50, top: 10 + 100, width: 30, height: 10 } });
  });

  test("non-uniform scale follows each axis", () => {
    const spot = cursorSpot({ x: 0, y: 0, w: 1280, h: 800 }, frame, { left: 0, top: 0, width: 320, height: 400 }, { left: 0, top: 0 })!;
    expect([spot.x, spot.y]).toEqual([160, 200]);
    expect(spot.ring).toEqual({ left: 0, top: 0, width: 320, height: 400 });
  });

  test("an element scrolled out of view keeps the tip on the picture's edge", () => {
    const spot = cursorSpot({ x: 100, y: 2000, w: 10, h: 10 }, frame, { left: 0, top: 0, width: 640, height: 400 }, { left: 0, top: 0 })!;
    expect(spot.y).toBe(400);
    expect(cursorSpot({ x: 100, y: -500, w: 10, h: 10 }, frame, { left: 0, top: 0, width: 640, height: 400 }, { left: 0, top: 0 })!.y).toBe(0);
  });

  test("no picture or a zero-size canvas draws nothing", () => {
    expect(cursorSpot({ x: 1, y: 1, w: 1, h: 1 }, null, { left: 0, top: 0, width: 10, height: 10 }, { left: 0, top: 0 })).toBeNull();
    expect(cursorSpot({ x: 1, y: 1, w: 1, h: 1 }, frame, { left: 0, top: 0, width: 0, height: 10 }, { left: 0, top: 0 })).toBeNull();
  });

  test("the cursor shows for CURSOR_SHOW_MS after the action", () => {
    expect(cursorFresh({ at: 1000 }, 1000 + CURSOR_SHOW_MS)).toBe(true);
    expect(cursorFresh({ at: 1000 }, 1001 + CURSOR_SHOW_MS)).toBe(false);
    expect(cursorFresh(null, 0)).toBe(false);
  });

  test("renders the drive cursor's arrow and name chip with the action label", () => {
    const html = renderToStaticMarkup(<ManagerCursorView spot={{ x: 10.4, y: 20.6, ring: { left: 1, top: 2, width: 3, height: 4 } }} label="click Sign in" by="Manager" />);
    expect(html).toContain("translate(10px, 21px)");
    expect(html).toContain("Manager: click Sign in");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("M1 1l6 15 2-6 6-2z");
  });
});

describe("pointing and the gate", () => {
  test("a left click points with the toggle on or Alt held; other clicks do not", () => {
    expect(isPointClick(true, { altKey: false, button: 0 })).toBe(true);
    expect(isPointClick(false, { altKey: true, button: 0 })).toBe(true);
    expect(isPointClick(false, { altKey: false, button: 0 })).toBe(false);
    expect(isPointClick(true, { altKey: true, button: 2 })).toBe(false);
  });

  test("the pointed line and the gate question", () => {
    expect(pointedLine('button "Pay"')).toBe('You pointed at button "Pay". Say what to do with it.');
    expect(pointedLine("")).toBe("You pointed at something on the page.");
    expect(gateQuestion("Sign in")).toBe("Boleh saya klik Sign in?");
  });

  test("the gate prompt asks with Yes and No and shows an answer error", () => {
    const html = renderToStaticMarkup(<GatePromptView name="Pay now" at={1} busy={false} error="nothing waits" onAnswer={() => {}} />);
    expect(html).toContain("Boleh saya klik Pay now?");
    expect(html).toContain(">Yes<");
    expect(html).toContain(">No<");
    expect(html).toContain("nothing waits");
  });

  test("after a refused answer the new question shows with the reason and both buttons usable", () => {
    const why = "The question changed before your answer arrived. Read the new one and answer again.";
    const html = renderToStaticMarkup(<GatePromptView name="Delete all" at={2} busy={false} error={why} onAnswer={() => {}} />);
    expect(html).toContain("Boleh saya klik Delete all?");
    expect(html).toContain(why);
    expect(html).not.toContain('disabled=""');
  });

  test("a click answers with the time of the question shown at that moment", () => {
    const sent: [boolean, number][] = [];
    for (const at of [1000, 2000]) {
      const view = GatePromptView({ name: "Pay now", at, busy: false, error: null, onAnswer: (allow, shown) => void sent.push([allow, shown]) });
      for (const click of clicksIn(view)) click();
    }
    expect(sent).toEqual([[true, 1000], [false, 1000], [true, 2000], [false, 2000]]);
  });

  test("the answer is posted with that time", async () => {
    const real = globalThis.fetch;
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)));
      return Response.json({ token: "t", gate: { verb: "click", answer: "yes" } });
    }) as unknown as typeof fetch;
    try {
      await postGate("b-x-1", true, 1234);
    } finally {
      globalThis.fetch = real;
    }
    expect(bodies.at(-1)).toEqual({ allow: true, at: 1234 });
  });
});
