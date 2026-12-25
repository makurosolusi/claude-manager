// A page downloaded when needed (T-1376 F8): what the reader sees when the download fails, and how the page still arrives.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { lazyPage } from "../src/web/lib/lazy.page.tsx";
import { WHATSNEW_IO } from "../src/web/lib/whatsnew.client.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

let restore = () => {};
const spies: { mockRestore(): void }[] = [];
beforeAll(() => {
  restore = installTinyDom();
  // The server cannot be reached, so nothing reloads and Try again loads in place (reloads: test/build.watch.test.ts).
  spies.push(spyOn(WHATSNEW_IO, "get").mockRejectedValue(new Error("connection refused")));
  spies.push(spyOn(console, "warn").mockImplementation(() => {}));
});
afterAll(async () => {
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  for (const spy of spies) spy.mockRestore();
  restore();
});

/** A page whose first `failures` downloads fail. */
function flaky(failures: number) {
  let asked = 0;
  return lazyPage("Probe", async () => {
    if (asked++ < failures) throw new Error("chunk is gone");
    return () => <p>the page itself</p>;
  });
}

async function open(Page: ReturnType<typeof flaky>) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(createElement(Page)));
  await Bun.sleep(20);
  return { box, close: () => flushSync(() => root.unmount()) };
}

test("a failed download says so, and Try again brings the page", async () => {
  const { box, close } = await open(flaky(1));
  expect(box.textContent).toContain("This page did not load.");
  press(box, "Try again");
  await Bun.sleep(20);
  expect(box.textContent).toBe("the page itself");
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

test("a failed quiet download is asked again when the page opens", async () => {
  const Page = flaky(1);
  await expect(Page.preload()).rejects.toThrow("load page Probe: chunk is gone");
  const { box, close } = await open(Page);
  expect(box.textContent).toBe("the page itself");
  close();
});
