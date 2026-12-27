import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { GatePromptView, ManagerCursorView, useHands } from "../src/web/components/browser.hands.tsx";
import { cursorFresh, cursorSpot, CURSOR_SHOW_MS, gateQuestion, isPointClick, keptNote, pointedLine, postGate, refusalSay } from "../src/web/lib/browser.hands.ts";
import { ManagersApiError, whyOf } from "../src/web/lib/managers.client.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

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
    const note = { id: "b-x-1", at: 1, text: "nothing waits", calm: false };
    const html = renderToStaticMarkup(<GatePromptView name="Pay now" at={1} busy={false} note={note} onAnswer={() => {}} />);
    expect(html).toContain("Boleh saya klik Pay now?");
    expect(html).toContain(">Yes<");
    expect(html).toContain(">No<");
    expect(html).toContain('role="alert"');
    expect(html).toContain("nothing waits");
    expect(html).not.toContain('disabled=""');
  });

  test("a note stays with its question; a changed-question note also outlives the next change; none survives no question", () => {
    const calm = { id: "b-x-1", at: 1, text: "changed", calm: true };
    const danger = { ...calm, calm: false };
    expect([keptNote(danger, "b-x-1", 1), keptNote(danger, "b-x-1", 2), keptNote(danger, "b-x-1", null)]).toEqual([danger, null, null]);
    expect([keptNote(calm, "b-x-1", 2), keptNote(calm, "b-x-1", 3), keptNote(calm, "b-x-1", null)]).toEqual([calm, calm, null]);
    expect(keptNote(calm, "b-other-1", 1)).toBeNull();
  });

  test("an error without a known code reads as the server's sentence, never the request", () => {
    expect(refusalSay(new ManagersApiError("POST", "/api/browser/sessions/b-x-1/gate", 500, "the disk is full"))).toBe("the disk is full");
    const none = new TypeError("fetch failed");
    expect(refusalSay(none)).toBe(whyOf(none));
  });

  test("a click answers with the time of the question shown at that moment", () => {
    const sent: [boolean, number][] = [];
    for (const at of [1000, 2000]) {
      const view = GatePromptView({ name: "Pay now", at, busy: false, note: null, onAnswer: (allow, shown) => void sent.push([allow, shown]) });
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

describe("a refused answer on an Indonesian page", () => {
  const CHANGED = "Pertanyaannya baru saja berganti, jadi jawaban tadi tidak dipakai. Ini yang baru.";
  const UNSEEN = "Jawaban Anda belum dipakai: ada browser agent lain yang belum bisa diperiksa. Tekan lagi sebentar lagi.";

  /** The stage's part: the hook stays while the question comes and goes. */
  function Stage({ at }: { at: number | null }) {
    const hands = useHands("b-x-1", at);
    return at === null ? null : <GatePromptView name="Pay" at={at} busy={hands.busy} note={hands.gateNote} onAnswer={hands.answer} />;
  }

  test("plain words by code; the changed note is calm and stays, the others leave with their question", async () => {
    const restore = installTinyDom();
    const real = globalThis.fetch;
    let code = "question-changed";
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) =>
      init?.method === "POST" ? Response.json({ error: "english", code }, { status: 409 }) : Response.json({ token: "t" })) as unknown as typeof fetch;
    setCurrentLang("id");
    const box = tinyBox();
    const root = createRoot(box);
    const draw = (at: number | null) => flushSync(() => root.render(<Stage at={at} />));
    const answer = async () => {
      flushSync(() => press(box, "Ya"));
      for (let i = 0; i < 6; i++) await Bun.sleep(2);
      flushSync(() => {});
    };
    try {
      draw(1);
      await answer();
      for (const at of [2, 3]) {
        draw(at);
        expect(markupOf(box)).toContain(`role="status">${CHANGED}`);
      }
      expect(markupOf(box)).toContain("text-muted-foreground");
      expect(markupOf(box)).not.toMatch(/POST|409|\/api|english|role="alert"|disabled=/);
      draw(null);
      draw(4);
      expect(markupOf(box)).not.toContain(CHANGED);
      code = "agent-unseen";
      await answer();
      expect(markupOf(box)).toContain(`role="alert">${UNSEEN}`);
      expect(markupOf(box)).toContain("text-tone-danger-fg");
      draw(5);
      expect(markupOf(box)).not.toContain(UNSEEN);
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(5); // React's scheduled work still reads `window`
      setCurrentLang("en");
      globalThis.fetch = real;
      restore();
    }
  });
});
