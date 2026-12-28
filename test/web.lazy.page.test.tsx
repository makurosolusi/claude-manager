// A page downloaded when needed (T-1376 F8, T-2047): what the reader sees when the download fails, and how the page still arrives.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { CanvasWaiting } from "../src/web/components/browser.canvas.lazy.tsx";
import { lazyCode, lazyPage } from "../src/web/lib/lazy.page.tsx";
import { decoderFor } from "../src/web/lib/use.browser.canvas.ts";
import type { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import { WHATSNEW_IO } from "../src/web/lib/whatsnew.client.ts";
import { smallCopy } from "../src/web/lib/workspace.attach.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore = () => {};
const spies: { mockRestore(): void }[] = [];
let server: "down" | "up" = "down";
beforeAll(() => {
  restore = installTinyDom();
  // While the server cannot be reached nothing reloads (reloads: test/build.watch.test.ts).
  spies.push(spyOn(WHATSNEW_IO, "get").mockImplementation(async () => {
    if (server === "down") throw new Error("connection refused");
    return { version: "1.0.0", builtAt: "a" } as Awaited<ReturnType<typeof WHATSNEW_IO.get>>;
  }));
  spies.push(spyOn(console, "warn").mockImplementation(() => {}));
});
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  for (const spy of spies) spy.mockRestore();
  restore();
});

/** A page whose first `failures` downloads fail; `asked()` counts them. */
function flaky(failures: number, options: Parameters<typeof lazyPage>[2] = {}) {
  let asked = 0;
  const Page = lazyPage("Probe", async () => {
    if (asked++ < failures) throw new Error("chunk is gone");
    return () => <p>the page itself</p>;
  }, { waits: [1], ...options });
  return Object.assign(Page, { asked: () => asked });
}

async function open(Page: (props: object) => React.JSX.Element, ms = 20) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(createElement(Page)));
  await Bun.sleep(ms);
  return { box, close: () => flushSync(() => root.unmount()) };
}

test.each(["up", "down"] as const)("server %s: code that fails twice arrives by itself, and nothing is said but Loading", async (state) => {
  server = state;
  const Page = flaky(2, { waits: [40] });
  const { box, close } = await open(Page, 10);
  expect(box.textContent).toBe("Loading…");
  await Bun.sleep(150);
  expect(box.textContent).toBe("the page itself");
  expect(Page.asked()).toBe(3);
  close();
});

test("server unreachable for ten tries, then back: the page arrives by itself", async () => {
  server = "down";
  const Page = flaky(10);
  const { box, close } = await open(Page, 150);
  expect(box.textContent).toBe("the page itself");
  expect(Page.asked()).toBe(11);
  close();
});

test("the third failure with the server there says so, stops trying, and Try again brings the page", async () => {
  server = "up";
  const Page = flaky(3);
  const { box, close } = await open(Page, 60);
  expect(box.textContent).toContain("This page did not load.");
  expect(Page.asked()).toBe(3);
  server = "down"; // the server is gone again: Try again loads in place instead of reloading
  press(box, "Try again");
  await Bun.sleep(20);
  expect(box.textContent).toBe("the page itself");
  close();
});

test("a failed quiet part draws nothing and is loaded again", async () => {
  server = "down";
  const Part = flaky(1, { quiet: true, waits: [40] });
  const { box, close } = await open(Part, 10);
  expect(box.textContent).toBe("");
  await Bun.sleep(80);
  expect(box.textContent).toBe("the page itself");
  close();
});

test("off screen the tries stop, and the next use starts again", async () => {
  server = "down";
  const Page = flaky(2, { waits: [40] });
  const first = await open(Page, 10);
  first.close();
  await Bun.sleep(100);
  expect(Page.asked()).toBe(1);
  const again = await open(Page, 120);
  expect(again.box.textContent).toBe("the page itself");
  again.close();
});

test("two of one page on screen share the download and the timer", async () => {
  server = "up";
  const Page = flaky(2);
  const { box, close } = await open(() => <><Page /><Page /></>, 60);
  expect(box.textContent).toBe("the page itselfthe page itself");
  expect(Page.asked()).toBe(3);
  close();
});

test("a quiet part draws nothing until it is loaded", async () => {
  let arrive = () => {};
  const Part = lazyPage("Quiet", () => new Promise<() => React.JSX.Element>((resolve) => { arrive = () => resolve(() => <p>the part</p>); }), { quiet: true });
  const { box, close } = await open(Part);
  expect(box.textContent).toBe("");
  arrive();
  await Bun.sleep(20);
  expect(box.textContent).toBe("the part");
  close();
});

/** Code an action runs, whose first `failures` downloads fail. */
function flakyCode(failures: number, waits: readonly number[] = [1]) {
  let asked = 0;
  const code = lazyCode("probe", async () => {
    if (asked++ < failures) throw new Error("chunk is gone");
    return { run: () => "ran" };
  }, waits);
  return Object.assign(code, { asked: () => asked });
}

test("an action's code: waits out a lost line, says so once, and is downloaded once for all that need it", async () => {
  server = "down";
  const code = flakyCode(5);
  const said: boolean[] = [];
  const [first, second] = await Promise.all([code.need({ onWaiting: (w) => said.push(w) }), code.need()]);
  expect([first.run(), second.run()]).toEqual(["ran", "ran"]);
  expect(said).toEqual([true, false]);
  await code.need();
  expect(code.asked()).toBe(6);
});

test("an action's code that never comes although the server is there: the action says why, and the next use asks again", async () => {
  server = "up";
  const code = flakyCode(3);
  await expect(code.need()).rejects.toThrow("A part of the dashboard did not load. Reload the page and try again.");
  expect(code.asked()).toBe(3);
  expect((await code.need()).run()).toBe("ran");
});

test("an action cancelled while its code is waited for ends at once", async () => {
  server = "down";
  const code = flakyCode(9, [10_000]);
  const stop = new AbortController();
  const done = code.need({ signal: stop.signal });
  await Bun.sleep(5);
  stop.abort(new Error("cancelled"));
  await expect(done).rejects.toThrow("cancelled");
  expect(code.asked()).toBe(1);
});

test("a picture whose shrinking code does not load goes as it is", async () => {
  const file = new File(["big"], "shot.png", { type: "image/png" });
  const missing = lazyCode<typeof import("../src/web/lib/picture.small.ts")>("small picture", () => Promise.reject(new Error("chunk is gone")));
  expect(await smallCopy(file, missing)).toBe(file);
});

test("a browser view before its code says the same, and keeps and answers the one picture of a still page", async () => {
  let push: (f: object) => void = () => {};
  const acked: unknown[] = [];
  const feed = { on: (_: string, cb: typeof push) => { push = cb; return () => {}; }, state: () => undefined, ack: async (...a: unknown[]) => void acked.push(a) } as unknown as BrowserFeed;
  const before = globalThis.createImageBitmap;
  globalThis.createImageBitmap = (async () => ({ close() {} })) as unknown as typeof createImageBitmap;
  const { box, close } = await open(() => <CanvasWaiting feed={feed} id="b-wait" connected input={false} variant="stage" label="view" placeholder="Waiting for the first picture" problem={null} />);
  try {
    expect(box.textContent).toContain("Waiting for the first picture");
    expect(box.textContent).toContain("Connecting");
    push({ id: "b-other", data: "AAAA", w: 1, h: 1, seq: 1 });
    push({ id: "b-wait", data: "AAAA", w: 8, h: 6, seq: 7 });
    await Bun.sleep(5);
    expect(acked).toEqual([["b-wait", 7]]);
    expect(decoderFor("b-wait").last).toMatchObject({ w: 8, h: 6 });
  } finally {
    close();
    globalThis.createImageBitmap = before;
  }
});

test("a failed quiet download is asked again when the page opens", async () => {
  const Page = flaky(1);
  await expect(Page.preload()).rejects.toThrow("load page Probe: chunk is gone");
  const { box, close } = await open(Page);
  expect(box.textContent).toBe("the page itself");
  close();
});
