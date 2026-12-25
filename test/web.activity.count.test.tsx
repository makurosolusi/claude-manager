import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";
import { WhatHappened } from "../src/web/components/protection.notices.tsx";

const realFetch = globalThis.fetch;
let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  globalThis.fetch = realFetch;
  restore();
});

const audit = { items: [], total: 0, page: 1, size: 25, facets: { decision: [], role: [], capability: [], project: [] }, logDetail: "standard" };

async function drawn(gaps: object[], tick: number): Promise<string> {
  globalThis.fetch = (async (url: string) => Response.json(String(url).includes("/api/windows") ? { gaps, open: [] } : audit)) as unknown as typeof fetch;
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(createElement(WhatHappened, { since: new Date(Date.now() - 7 * 86_400_000).toISOString(),range: "7d", dataVersion: tick, params: new URLSearchParams() })));
  await Bun.sleep(40);
  const html = markupOf(box);
  flushSync(() => root.unmount());
  return html;
}

describe("the count above what happened", () => {
  test("no zero stands above a window row", async () => {
    const at = Date.now() - 3_600_000;
    const html = await drawn([{ from: new Date(at - 240_000).toISOString(), to: new Date(at).toISOString(), minutes: 4 }], 1);
    expect(html).toContain("No dashboard window was connected");
    expect(html).not.toContain("0 notices");
  });
  test("an empty list still says zero", async () => {
    expect(await drawn([], 2)).toContain("0 notices");
  });
});
