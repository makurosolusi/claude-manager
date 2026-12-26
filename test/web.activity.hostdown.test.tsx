// A stopped background service: one explanation, one button, and nothing claimed that was not checked (T-1662).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import { ActivityAll } from "../src/web/components/activity.all.tsx";
import { CentralSide } from "../src/web/components/central.side.tsx";
import { NotesList } from "../src/web/components/notes.list.tsx";
import { forgetReads } from "../src/web/lib/api.client.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { NO_FILTER } from "../src/web/lib/notes.view.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

let restore = (): void => undefined;
const realFetch = globalThis.fetch;
const realWarn = console.warn;
beforeAll(() => { restore = installTinyDom(); });
afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; resetSession(); forgetReads(); });
afterAll(async () => {
  closeManagersSocket();
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
});

const STOPPED = { hostDown: true, error: "claude-manager host is not running", action: "start-host" };
const count = (text: string, part: string) => text.split(part).length - 1;

/** Draws `node` while every read but the page token answers `reply`. */
async function drawn(node: ReactNode, reply: (url: string) => Response | Promise<Response>): Promise<{ said: string; markup: string }> {
  globalThis.fetch = (async (input: string | URL | Request) => (String(input).includes("/api/session") ? Response.json({ token: "t", write: true }) : reply(String(input)))) as unknown as typeof fetch;
  console.warn = () => {};
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(node));
  await Bun.sleep(80);
  const out = { said: box.textContent!, markup: markupOf(box) };
  flushSync(() => root.unmount());
  return out;
}

// Only the answered approvals are read through the host; the other sources come from the dashboard's own database.
test("Activity: a stopped service gives one Start button and no 'All quiet'", async () => {
  const { said } = await drawn(<ActivityAll tick={0} />, (url) => Response.json(url.includes("/api/approvals") ? STOPPED : { items: [], total: 0, gaps: [], requests: [], approvals: [], devices: [], managers: [] }));
  expect(count(said, "Start it")).toBe(1);
  expect(said).not.toContain("All quiet");
  expect(said).not.toContain("Skipped here.");
});

test("Activity: another failure keeps its own words and Try again, and is not quiet either", async () => {
  const { said } = await drawn(<ActivityAll tick={0} />, () => Response.json({ error: "broken" }, { status: 500 }));
  expect(said).toContain("Skipped here.");
  expect(said).toContain("Try again");
  expect(said).not.toContain("Start it");
  expect(said).not.toContain("All quiet");
});

test("Activity: while the answered approvals have not answered it is loading, not quiet", async () => {
  const { said } = await drawn(<ActivityAll tick={0} />, (url) => (url.includes("/api/approvals") ? new Promise<Response>(() => {}) : Response.json({ items: [], total: 0, gaps: [], requests: [], approvals: [], devices: [], managers: [] })));
  expect(said).toContain("Loading…");
  expect(said).not.toContain("All quiet");
});

test("Central's left column: one quiet line about the stopped service, no retry button", async () => {
  const { said, markup } = await drawn(<CentralSide readOnly={false} onNavigate={() => {}} />, () => Response.json(STOPPED, { status: 503 }));
  expect(count(markup, "The background service is off")).toBe(1);
  expect(said).not.toContain("Try again");
  expect(said).not.toContain("Couldn't check what waits");
});

test("Notes: a stopped service shows one Start button and keeps the list", () => {
  const note: NoteMeta = { id: "id000001", project: "_global", path: "x.md", title: "Kept note", tags: [], pinned: false, template: "none", created: "2026-12-10T08:00:00Z", updated: "2026-12-18T11:00:00Z" };
  const list = (hostDown: boolean) => renderToStaticMarkup(<NotesList items={[note]} total={1} loading={false} error="Out of date." hostDown={hostDown} filter={NO_FILTER} onFilter={() => {}} selectedId={null} now={Date.parse("2026-12-18T12:00:00Z")} onOpen={() => {}} />);
  expect(count(list(true), "Start it")).toBe(1);
  expect(list(true)).toContain("Kept note");
  expect(list(false)).not.toContain("Start it");
  expect(list(false)).toContain('role="alert"');
});
