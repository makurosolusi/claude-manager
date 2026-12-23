import { describe, expect, test } from "bun:test";
import { holdBack, type BackWindow } from "../src/web/lib/workspace.floats.use.ts";

/** A window with a real back stack: `chat` is the entry the page is on, `root` the one before it. Back answers a moment later, as browsers do. */
function fakeWindow() {
  const target = new EventTarget();
  const stack: { url: string; state: unknown }[] = [{ url: "#root", state: { idx: 0 } }, { url: "#chat", state: { idx: 1 } }];
  let at = 1;
  const history = {
    get state() { return stack[at]!.state; },
    pushState: (state: unknown) => { stack.splice(at + 1, stack.length, { url: stack[at]!.url, state }); at++; },
    back: () => void setTimeout(() => { at--; target.dispatchEvent(new Event("popstate")); }),
  };
  const win = { addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target), history } as unknown as BackWindow;
  return { win, url: () => stack[at]!.url, depth: () => at, state: () => stack[at]!.state };
}
const tick = () => Bun.sleep(5);

describe("Back on a phone closes the open window first, then the chat (X22)", () => {
  test("the first Back closes the window over the chat, the second leaves the chat", async () => {
    const w = fakeWindow();
    let closed = 0;
    const release = holdBack(() => { closed++; }, w.win);
    expect(w.state()).toEqual({ idx: 1, sheet: true }); // the router's own mark stays
    w.win.history.back();
    await tick();
    expect([closed, w.url()]).toEqual([1, "#chat"]);
    release();
    await tick();
    expect(w.url()).toBe("#chat");
    w.win.history.back();
    await tick();
    expect([closed, w.url()]).toEqual([1, "#root"]);
  });

  test("closed with ✕ or Esc: its entry goes with it, so the next Back is the chat's", async () => {
    const w = fakeWindow();
    let closed = 0;
    holdBack(() => { closed++; }, w.win)();
    await tick();
    expect([closed, w.url(), w.depth()]).toEqual([0, "#chat", 1]);
  });

  test("a second window opened over the first takes its place: one Back closes it, whichever of the two went first", async () => {
    for (const newFirst of [true, false]) {
      const w = fakeWindow();
      const closed: string[] = [];
      const first = holdBack(() => closed.push("first"), w.win);
      if (!newFirst) first();
      const second = holdBack(() => closed.push("second"), w.win);
      if (newFirst) first();
      await tick();
      expect([closed, w.depth()]).toEqual([[], 2]);
      w.win.history.back();
      await tick();
      expect([closed, w.url(), w.depth()]).toEqual([["second"], "#chat", 1]);
      second();
      await tick();
      expect(w.depth()).toBe(1);
    }
  });
});
