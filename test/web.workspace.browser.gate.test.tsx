import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceBrowserAgent } from "../src/web/components/workspace.browser.agent.tsx";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { session } from "./web.browser.view.test.ts";

// The panel beside the chat answers a held click, as the big live view does.

const noop = () => {};
const gate = { key: "", verb: "click", name: "Log in", at: 7, answer: null };
const ask = { id: "p1", origin: "https://example.com", wants: ["camera" as const], at: 1, computer: "mac" };
const panel = (viewed: BrowserSession) => {
  const wb = { ready: true, failed: null, feed: null, viewed, list: [viewed], follow: true, setFollow: noop, pick: noop, end: noop, error: null, connected: false } as never;
  return createElement(WorkspaceBrowserAgent, { wb, chatId: null, visible: true, max: false, onMax: noop, canMax: false, onToast: noop });
};
const html = (over: Partial<BrowserSession>) => renderToStaticMarkup(panel(session(over)));
const times = (out: string, text: string) => out.split(text).length - 1;

describe("a waiting browser in the panel", () => {
  test("a held click shows the box with Yes and No, once and with no yellow line", () => {
    const out = html({ gate });
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain(">Yes<");
    expect(out).toContain(">No<");
    expect(times(out, ">May I click Log in?<")).toBe(1);
    expect(out).not.toContain("Needs you: ");
  });

  test("a site's question goes first and is not said twice", () => {
    const out = html({ ask, gate, attention: "example.com wants to use the camera" });
    expect(times(out, 'role="alertdialog"')).toBe(1);
    expect(out).not.toContain("May I click");
    expect(out).not.toContain("Needs you: ");
  });

  test("the agent's own request keeps the yellow line; a browser that waits for nothing has neither", () => {
    const out = html({ attention: "log in to the bank" });
    expect(out).toContain("Needs you: log in to the bank");
    expect(out).not.toContain('role="alertdialog"');
    const quiet = html({});
    expect(quiet).not.toContain("Needs you: ");
    expect(quiet).not.toContain('role="alertdialog"');
  });

  test("the box stands above the picture and Take over is quiet only while it does", () => {
    const takeOver = (out: string) => out.split("<button").find((b) => b.split("</button>")[0]!.endsWith("Take over")) ?? "";
    const asked = html({ gate });
    expect(asked.indexOf('role="alertdialog"')).toBeLessThan(asked.indexOf("<canvas"));
    expect(takeOver(asked)).toContain('data-variant="outline"');
    expect(takeOver(html({}))).toContain('data-variant="default"');
  });

  test("No posts the answer once for the question shown, and the box goes with the question", async () => {
    const restore = installTinyDom();
    const real = globalThis.fetch;
    const posted: unknown[] = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (init?.method === "POST" && String(url).endsWith("/gate")) posted.push(JSON.parse(String(init.body)));
      return Response.json({ token: "t", gate: { verb: "click", answer: "no" } });
    }) as unknown as typeof fetch;
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(panel(session({ gate }))));
      flushSync(() => press(box, "No"));
      flushSync(() => press(box, "No"));
      for (let i = 0; i < 6; i++) await Bun.sleep(2);
      expect(posted).toEqual([{ allow: false, at: 7 }]);
      // Accepted, with the question still on screen: working again, Take over still quiet.
      expect(markupOf(box)).toContain("Working");
      expect(markupOf(box)).not.toContain("Needs you");
      // The button's class holds a ">", so split the markup by button instead of matching one tag.
      expect(markupOf(box).split("<BUTTON").find((b) => b.includes("Take over</>"))).toContain('data-variant="outline"');
      flushSync(() => root.render(panel(session({ gate: null }))));
      expect(markupOf(box)).not.toContain("May I click");
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(5); // React's scheduled work still reads `window`
      globalThis.fetch = real;
      restore();
    }
  });
});
