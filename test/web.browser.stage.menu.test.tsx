import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { BrowserStageMenu } from "../src/web/components/browser.stage.menu.tsx";
import { BrowserStage } from "../src/web/components/browser.stage.tsx";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { ownerSession, session } from "./web.browser.view.test.ts";

// The live view on a phone (the "…" menu and its recording line) and just after the owner answered Yes or No.

const noop = () => {};
const gate = { key: "", verb: "click", name: "Pay", at: 7, answer: null };
const stage = (s = session()) => <BrowserStage session={s} feed={null} now={0} error={null} onClose={noop} onEnd={noop} />;
const entries = (html: string) => [...html.matchAll(/<button[^>]*role="menuitem"[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<svg.*?<\/svg>/g, ""));
/** The Take over button in the tiny page's markup (its class holds a ">", so split rather than match the tag). */
const takeOver = (out: string) => out.split("<BUTTON").find((b) => /Take over<\/>/.test(b.split("</>")[0] + "</>")) ?? "";

/** Draws `el` in the tiny page with every request answered by `reply`, and gives the box to `act`. */
async function drawn(el: ReactElement, reply: (url: string) => Response, act: (box: HTMLElement, settle: () => Promise<void>) => Promise<void>) {
  const restore = installTinyDom();
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => (String(url).includes("/api/") && !String(url).endsWith("token") ? reply(String(url)) : Response.json({ token: "t" }))) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  try {
    flushSync(() => root.render(el));
    await act(box, async () => { for (let i = 0; i < 6; i++) await Bun.sleep(2); });
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(5); // React's scheduled work still reads `window`
    globalThis.fetch = real;
    restore();
  }
}

describe("phone menu", () => {
  test("lists what the mode has, End session last; Close comes after it in the header", () => {
    const html = renderToStaticMarkup(stage());
    expect(entries(html)).toEqual(["Point", "Record 10 s", "Site permissions", "End session"]);
    expect(html.indexOf('aria-label="Close this view"')).toBeGreaterThan(html.indexOf('aria-haspopup="menu"'));
    expect(entries(renderToStaticMarkup(stage(ownerSession())))).toEqual(["Point", "Record 10 s", "Site permissions"]);
    expect(entries(renderToStaticMarkup(stage(ownerSession({ login: true }))))).toEqual(["Site permissions"]);
  });

  test("End session runs the handler it was given", async () => {
    let ended = 0;
    await drawn(<BrowserStageMenu session={session()} pointing={false} recording={false} onEnd={() => ended++} />, () => Response.json({}), async (box) => {
      flushSync(() => press(box, "End session"));
      expect(ended).toBe(1);
    });
  });

  test("Record says it records, then where it was saved", async () => {
    await drawn(stage(), () => Response.json({ path: "/tmp/a.webm", summary: "10 s clip" }), async (box, settle) => {
      flushSync(() => press(box, "Record 10 s"));
      expect(markupOf(box)).toContain("Recording 10 s…");
      await settle();
      expect(markupOf(box)).toContain("Saved: 10 s clip");
      expect(markupOf(box)).not.toContain("Recording 10 s…");
    });
  });

  test("a recording that fails says why", async () => {
    await drawn(stage(), () => Response.json({ error: "no ffmpeg" }, { status: 500 }), async (box, settle) => {
      flushSync(() => press(box, "Record 10 s"));
      await settle();
      expect(markupOf(box)).toContain("no ffmpeg");
    });
  });
});

describe("Escape in the live view", () => {
  /** Draws the stage, then presses Escape on the page as `over` says it arrives. */
  const escape = async (s: ReturnType<typeof session>, over: { defaultPrevented?: boolean; repeat?: boolean } = {}) => {
    let closed = 0;
    let used = false;
    const listeners: ((e: object) => void)[] = [];
    const el = <BrowserStage session={s} feed={null} now={0} error={null} onClose={() => closed++} />;
    const restoreDom = installTinyDom();
    const win = globalThis.window as unknown as { addEventListener: (type: string, fn: (e: object) => void) => void };
    const real = win.addEventListener;
    win.addEventListener = (type, fn) => void (type === "keydown" && listeners.push(fn));
    try {
      await drawn(el, () => Response.json({}), async (_box, settle) => {
        await settle();
        const e = { key: "Escape", defaultPrevented: false, preventDefault: () => void (used = true), ...over };
        for (const fn of listeners) fn(e);
      });
    } finally {
      win.addEventListener = real;
      restoreDom();
    }
    return { closed, used };
  };

  test("with nothing open it closes the view and marks the key used", async () => {
    expect(await escape(session())).toEqual({ closed: 1, used: true });
  });

  test("a key the menu already used, or a held key's repeat, closes nothing more", async () => {
    expect((await escape(session(), { defaultPrevented: true })).closed).toBe(0);
    expect((await escape(session(), { repeat: true })).closed).toBe(0);
  });

  test("while driving it belongs to the page: the view stays and the key is not marked used", async () => {
    expect(await escape(session({ control: "owner" }))).toEqual({ closed: 0, used: false });
  });
});

describe("just after the answer, with the question still on screen", () => {
  const answered = async (button: "Yes" | "No", status = 200) => {
    let out = "";
    await drawn(stage(session({ gate })), () => Response.json(status === 200 ? { gate: { verb: "click", answer: "yes" } } : { error: "too late" }, { status }), async (box, settle) => {
      flushSync(() => press(box, button));
      await settle();
      out = markupOf(box);
    });
    return out;
  };

  test("Yes: working again, Take over stays quiet, the footer says who clicks", async () => {
    const out = await answered("Yes");
    expect(out).toContain("Working");
    expect(out).not.toContain("Waiting for you");
    expect(out).toContain("Otto clicks it now.");
    expect(takeOver(out)).toContain('data-variant="outline"');
  });

  test("No: the footer only says he is watching", async () => {
    const out = await answered("No");
    expect(out).toContain("You are watching.");
    expect(out).not.toContain("Take over to click");
    expect(out).not.toContain("Waiting for you");
    expect(takeOver(out)).toContain('data-variant="outline"');
  });

  test("a refused answer goes back to waiting", async () => {
    const out = await answered("Yes", 409);
    expect(out).toContain("Waiting for you");
    expect(out).toContain("Answer the question above.");
    expect(takeOver(out)).toContain('data-variant="outline"');
  });

  test("the question stands above the picture, not on it", () => {
    const html = renderToStaticMarkup(stage(session({ gate })));
    expect(html.indexOf('role="alertdialog"')).toBeLessThan(html.indexOf("<canvas"));
    expect(html.match(/<div role="alertdialog"[^>]*>/)![0]).not.toContain("absolute");
  });
});
