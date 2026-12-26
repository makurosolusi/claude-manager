import { expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useComingCard } from "../src/web/components/workspace.dock.coming.tsx";
import { forgetReads } from "../src/web/lib/api.client.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// The headline counts due reminders also while the Reminders card is hidden (T-1662). test-only fixtures
test.each([
  ["loading", () => new Promise<Response>(() => {})],
  ["failed", async () => Response.json({ error: "broken" }, { status: 500 })],
] as const)("a reminders read that is %s is told to the headline", async (state, answer) => {
  const restore = installTinyDom();
  const real = globalThis.fetch;
  forgetReads();
  globalThis.fetch = answer as unknown as typeof fetch;
  const root = createRoot(tinyBox());
  let seen = "";
  const Probe = () => { seen = useComingCard(false).reminders; return null; };
  try {
    flushSync(() => root.render(createElement(Probe)));
    await Bun.sleep(50);
    expect(seen).toBe(state);
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's own scheduled work needs the page
    globalThis.fetch = real;
    restore();
    forgetReads();
  }
});

test("a hidden Reminders card still reads the reminders, and only them", async () => {
  const restore = installTinyDom();
  const real = globalThis.fetch;
  const asked: string[] = [];
  forgetReads();
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    return Response.json({ items: [{ id: "r1", text: "call", due: "2026-01-01T00:00:00Z", scope: "global", author: "owner", status: "open" }] });
  }) as unknown as typeof fetch;
  const root = createRoot(tinyBox());
  let due = -1;
  const Probe = () => { due = useComingCard(false).due; return null; };
  try {
    flushSync(() => root.render(createElement(Probe)));
    await Bun.sleep(50);
    expect(due).toBe(1);
    expect(asked.filter((u) => u.includes("reminders"))).toHaveLength(1);
    expect(asked.filter((u) => u.includes("jobs"))).toHaveLength(0);
  } finally {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's own scheduled work needs the page
    globalThis.fetch = real;
    restore();
    forgetReads();
  }
});
