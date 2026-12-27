import { describe, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { GatePromptView, ManagerCursorView, useHands } from "../src/web/components/browser.hands.tsx";
import { CHECKING_AFTER_MS, cursorFresh, cursorLabel, cursorSpot, CURSOR_SHOW_MS, cursorWhileAsked, gateQuestion, isPointClick, keptNote, pointedLine, postGate, REOPEN_AFTER_MS, refusalSay, SETTLE_MS } from "../src/web/lib/browser.hands.ts";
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
    expect(gateQuestion("Sign in")).toBe("May I click Sign in?");
    expect(gateQuestion("")).toBe("May I click this?");
  });

  test("the gate prompt asks with Yes and No and shows an answer error", () => {
    const note = { id: "b-x-1", at: 1, text: "nothing waits", calm: false };
    const html = renderToStaticMarkup(<GatePromptView name="Pay now" at={1} busy={false} note={note} onAnswer={() => {}} />);
    expect(html).toContain("May I click Pay now?");
    expect(html).toContain(">Yes<");
    expect(html).toContain(">No<");
    expect(html).toContain('role="alert"');
    expect(html).toContain("nothing waits");
    expect(html).not.toContain('disabled=""');
  });

  test("a red note stays with its question; a changed-question note binds to the next one; none survives no question", () => {
    const calm = { id: "b-x-1", at: 1, text: "changed", calm: true };
    const danger = { ...calm, calm: false };
    expect([keptNote(danger, "b-x-1", 1), keptNote(danger, "b-x-1", 2), keptNote(danger, "b-x-1", null)]).toEqual([danger, null, null]);
    expect(keptNote(calm, "b-x-1", 1)).toBe(calm);
    const bound = keptNote(calm, "b-x-1", 2)!;
    expect(bound).toEqual({ ...calm, shownAt: 2 });
    expect(keptNote(bound, "b-x-1", 2)).toBe(bound);
    expect([keptNote(bound, "b-x-1", 3), keptNote(bound, "b-x-1", null)]).toEqual([null, null]);
    expect(keptNote(calm, "b-other-1", 1)).toBeNull();
  });

  test("an error without a known code reads as the server's sentence, never the request", () => {
    expect(refusalSay(new ManagersApiError("POST", "/api/browser/sessions/b-x-1/gate", 500, "the disk is full"))).toBe("the disk is full");
    const none = new TypeError("fetch failed");
    expect(refusalSay(none)).toBe(whyOf(none));
  });

  test("a name that deletes makes Yes a red 'Yes, delete'; others stay a plain Yes", () => {
    const view = (name: string) => renderToStaticMarkup(<GatePromptView name={name} at={1} busy={false} note={null} onAnswer={() => {}} />);
    for (const name of ["Delete account", "Remove", "Erase data", "Hapus akun", "Menghapus semua", "Buang"]) {
      expect(view(name)).toMatch(/data-variant="destructive"[^>]*>Yes, delete</);
    }
    for (const name of ["Log in", "Undeleted items", ""]) expect(view(name)).toMatch(/data-variant="default"[^>]*>Yes</);
    setCurrentLang("id");
    try {
      expect(view("Hapus akun")).toContain(">Ya, hapus<");
    } finally {
      setCurrentLang("en");
    }
  });

  test("the cursor's verb is in the owner's language; an unknown one stays", () => {
    const labels = ["click OK", "dblclick OK", "fill Nama", "type Nama", "check A", "uncheck A", "select B", "hover C", "scroll D", "constructor x"];
    expect(labels.map(cursorLabel)).toEqual(labels);
    setCurrentLang("id");
    try {
      expect(labels.map(cursorLabel)).toEqual(["klik OK", "klik dua kali OK", "isi Nama", "isi Nama", "centang A", "hapus centang A", "pilih B", "tunjuk C", "scroll D", "constructor x"]);
    } finally {
      setCurrentLang("en");
    }
  });

  test("while a question waits only a newer action keeps its cursor", () => {
    const cursor = { x: 1, y: 1, w: 1, h: 1, label: "click A", at: 10 };
    expect([cursorWhileAsked(cursor, 10), cursorWhileAsked(cursor, 11), cursorWhileAsked(null, 1)]).toEqual([null, null, null]);
    expect(cursorWhileAsked(cursor, 9)).toBe(cursor);
    expect(cursorWhileAsked(cursor, null)).toBe(cursor);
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
    const hands = useHands("b-x-1", at, "Otter");
    return at === null ? null : <GatePromptView name="Pay" at={at} busy={hands.busy} note={hands.gateNote} onAnswer={hands.answer} />;
  }

  const CHECKING = "Diterima. Satu pemeriksaan singkat dulu…";
  const GOT_YES = "Ya diterima. Otter mengkliknya sekarang…";
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Bun.sleep(2);
    flushSync(() => {});
  };

  /** A mounted stage in Indonesian; `reply` answers each POST. */
  async function onStage(reply: () => Response | Promise<Response>, run: (s: { draw: (at: number | null) => void; yes: () => void; no: () => void; html: () => string; close: () => void }) => Promise<void>) {
    const restore = installTinyDom();
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => (init?.method === "POST" ? reply() : Response.json({ token: "t" }))) as unknown as typeof fetch;
    setCurrentLang("id");
    const box = tinyBox();
    const root = createRoot(box);
    let open = true;
    const close = () => {
      if (open) flushSync(() => root.unmount());
      open = false;
    };
    try {
      await run({ draw: (at) => flushSync(() => root.render(<Stage at={at} />)), yes: () => flushSync(() => press(box, "Ya")), no: () => flushSync(() => press(box, "Tidak")), html: () => markupOf(box), close });
    } finally {
      close();
      await Bun.sleep(5); // React's scheduled work still reads `window`
      setCurrentLang("en");
      globalThis.fetch = real;
      restore();
    }
  }
  const refusal = (code: string) => Response.json({ error: "english", code }, { status: 409 });
  const held = () => {
    let release!: (r: Response) => void;
    const reply = new Promise<Response>((r) => (release = r));
    return { reply: () => reply, release };
  };

  test("the changed note waits for the new question, stands under it alone, and never comes back", () =>
    onStage(() => refusal("question-changed"), async (s) => {
      s.draw(1);
      s.yes();
      await settle();
      expect(s.html()).not.toContain(CHANGED);
      s.draw(2);
      s.draw(2);
      expect(s.html()).toContain(`role="status">${CHANGED}`);
      expect(s.html()).toContain("text-muted-foreground");
      expect(s.html()).not.toMatch(/POST|409|\/api|english|role="alert"|disabled=/);
      s.draw(3);
      expect(s.html()).not.toContain(CHANGED);
      s.draw(null);
      s.draw(4);
      expect(s.html()).not.toContain(CHANGED);
    }));

  test("the changed note stands under the new question already on screen, and leaves when the question goes", () => {
    const h = held();
    return onStage(h.reply, async (s) => {
      s.draw(1);
      s.yes();
      s.draw(2);
      h.release(refusal("question-changed"));
      await settle();
      expect(s.html()).toContain(CHANGED);
      s.draw(null);
      s.draw(4);
      expect(s.html()).not.toContain(CHANGED);
    });
  });

  test("a red note leaves with its question", () =>
    onStage(() => refusal("agent-unseen"), async (s) => {
      s.draw(1);
      s.yes();
      await settle();
      expect(s.html()).toContain(`role="alert">${UNSEEN}`);
      expect(s.html()).toContain("text-tone-danger-fg");
      s.draw(2);
      expect(s.html()).not.toContain(UNSEEN);
    }));

  test("a quick answer never shows the checking line", () =>
    onStage(() => Response.json({ gate: null }), async (s) => {
      s.draw(1);
      s.yes();
      expect(s.html()).not.toContain(CHECKING);
      await Bun.sleep(1100);
      flushSync(() => {});
      expect(s.html()).not.toContain(CHECKING);
    }));

  test("a slow answer shows one calm checking line after 1 s, under its own question only, until it is decided", () => {
    const h = held();
    return onStage(h.reply, async (s) => {
      s.draw(1);
      s.yes();
      await Bun.sleep(700);
      flushSync(() => {});
      expect(s.html()).not.toContain(CHECKING);
      await Bun.sleep(500);
      flushSync(() => {});
      expect(s.html()).toContain(`role="status">${CHECKING}`);
      expect(s.html()).not.toContain('role="alert"');
      expect(s.html().indexOf(CHECKING)).toBeGreaterThan(s.html().indexOf(">Tidak<"));
      s.draw(2);
      expect(s.html()).not.toContain(CHECKING);
      s.draw(1);
      h.release(refusal("agent-unseen"));
      await settle();
      expect(s.html()).not.toContain(CHECKING);
      expect(s.html()).toContain(UNSEEN);
    });
  }, 10_000);

  const accepted = () => Response.json({ gate: null });
  const off = (html: string) => html.match(/disabled=/g)?.length ?? 0;

  test("after an accepted yes the buttons stay off, with one received line under them, until another question or none", () => {
    let posts = 0;
    return onStage(() => (posts++, accepted()), async (s) => {
      s.draw(1);
      s.yes();
      await settle();
      expect(off(s.html())).toBe(2);
      expect(s.html()).toContain(`role="status">${GOT_YES}`);
      expect(s.html().indexOf(GOT_YES)).toBeGreaterThan(s.html().indexOf(">Tidak<"));
      s.yes();
      await settle();
      expect(posts).toBe(1);
      s.draw(2);
      expect(off(s.html())).toBe(0);
      expect(s.html()).not.toContain(GOT_YES);
      await Bun.sleep(SETTLE_MS + 100);
      s.yes();
      await settle();
      s.draw(null);
      s.draw(2);
      expect(off(s.html())).toBe(0);
    });
  });

  test("after an accepted no the line says it is not clicked", () =>
    onStage(accepted, async (s) => {
      s.draw(1);
      s.no();
      await settle();
      expect(s.html()).toContain('role="status">Baik, tidak diklik.');
      expect(off(s.html())).toBe(2);
    }));

  test("a question that replaces one ignores presses for half a second, without greying; the first answers at once", () => {
    let posts = 0;
    return onStage(() => (posts++, accepted()), async (s) => {
      s.draw(1);
      s.yes();
      await settle();
      expect(posts).toBe(1);
      s.draw(null); // the old question leaves before the next one arrives
      s.draw(2);
      s.yes();
      await settle();
      expect([posts, off(s.html())]).toEqual([1, 0]);
      await Bun.sleep(SETTLE_MS + 100);
      s.yes();
      await settle();
      expect(posts).toBe(2);
    });
  });

  test("a refused yes gives the buttons back at once", () =>
    onStage(() => refusal("not-waiting"), async (s) => {
      s.draw(1);
      s.yes();
      await settle();
      expect(off(s.html())).toBe(0);
      expect(s.html()).toContain('role="alert"');
    }));

  test("the same question still there long after the accepted yes opens its buttons again", () =>
    onStage(accepted, async (s) => {
      const real = globalThis.setTimeout;
      let reopen: (() => void) | undefined;
      globalThis.setTimeout = ((fn: () => void, ms?: number) => (ms === REOPEN_AFTER_MS ? ((reopen = fn), real(() => {}, 0)) : real(fn, ms))) as typeof setTimeout;
      try {
        s.draw(1);
        s.yes();
        await settle();
        expect(REOPEN_AFTER_MS).toBe(5000);
        expect(off(s.html())).toBe(2);
        flushSync(() => reopen!());
        expect(off(s.html())).toBe(0);
      } finally {
        globalThis.setTimeout = real;
      }
    }));

  test("closing while an answer waits leaves no timer behind", () => {
    const h = held();
    return onStage(h.reply, async (s) => {
      const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
      const waiting = new Set<unknown>();
      globalThis.setTimeout = ((fn: () => void, ms?: number) => {
        const t = real.set(fn, ms);
        if (ms === CHECKING_AFTER_MS) waiting.add(t);
        return t;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((t: ReturnType<typeof setTimeout>) => (waiting.delete(t), real.clear(t))) as typeof clearTimeout;
      try {
        s.draw(1);
        s.yes();
        await settle();
        expect(waiting.size).toBe(1);
        s.close();
        expect(waiting.size).toBe(0);
      } finally {
        globalThis.setTimeout = real.set;
        globalThis.clearTimeout = real.clear;
        h.release(Response.json({ gate: null }));
      }
    });
  });
});
