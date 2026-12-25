// The speed limit of a page switch (docs/plans/fast-dashboard.md F12): going A, B, A again shows A with no request first.
// The clock is virtual and every answer is given by hand, so a loaded runner can't fail it.
import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useApi } from "../src/web/lib/api.client.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "../src/web/lib/net.queue.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const A = Array.from({ length: 8 }, (_, i) => `/api/a${i}`);
const B = Array.from({ length: 8 }, (_, i) => `/api/b${i}`);
const AWAY_MS = 60_000;
/** Every render of a part: what it showed and how many requests had started by then. */
const renders: { path: string; v: string | undefined; started: number }[] = [];

const realFetch = globalThis.fetch;
const waiting: (() => void)[] = [];
let started = 0;
let inFlight = 0;
let most = 0;
let restore = () => {};

beforeAll(() => {
  restore = installTinyDom();
  const server = (input: RequestInfo | URL) => new Promise<Response>((resolve) => {
    started++;
    most = Math.max(most, ++inFlight);
    waiting.push(() => { inFlight--; resolve(Response.json({ v: new URL(String(input), "http://x").pathname.slice(5) })); });
  });
  globalThis.fetch = createQueue(server as typeof fetch, { max: MAX_READS, maxLow: MAX_LOW_READS }) as typeof fetch;
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterAll(async () => {
  await Bun.sleep(5); // React's scheduler looks at `window` once after the last unmount
  setSystemTime();
  resetStore();
  globalThis.fetch = realFetch;
  restore();
});

const turn = () => Bun.sleep(0);
async function answerAll() {
  for (await turn(); waiting.length; await turn()) waiting.shift()!();
}

function Part({ path }: { path: string }) {
  const v = useApi<{ v: string }>(path).data?.v;
  renders.push({ path, v, started });
  return createElement("i", null, `${v ?? "..."};`);
}
const page = (paths: string[]) => createElement("div", { key: paths[0] }, paths.map((path) => createElement(Part, { key: path, path })));
const shown = (paths: string[]) => paths.map((p) => `${p.slice(5)};`).join("");

test("the return to a page needs no request before its content, and at most 5 reads run at once", async () => {
  const box = tinyBox();
  const root = createRoot(box);
  for (const paths of [A, B]) {
    flushSync(() => root.render(page(paths)));
    await answerAll();
    expect(box.textContent).toBe(shown(paths));
    setSystemTime(new Date(Date.now() + AWAY_MS));
  }
  const before = started;
  renders.length = 0;
  flushSync(() => root.render(page(A)));
  expect(box.textContent).toBe(shown(A));
  expect(renders.slice(0, A.length)).toEqual(A.map((path) => ({ path, v: path.slice(5), started: before })));
  await answerAll(); // the old answers are read again behind the content
  expect(most).toBe(5);
  flushSync(() => root.unmount());
});
