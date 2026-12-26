// T-1406: after `host stop` the "Your requests" card keeps what it has and shows no "couldn't check".
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { resetStore } from "../src/web/lib/api.store.ts";
import { useDockRead,type DockRead } from "../src/web/lib/workspace.dock.read.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

let restore = () => {};
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  restore();
});

const down = (body: Record<string, unknown>) => new FilesError("GET", "/api/tasks/requests", 503, "host is down", "host-down", body);

/** What a card holds after `reads`, one after another; an Error is thrown. */
async function after(...reads: unknown[]): Promise<DockRead<string>> {
  let now!: DockRead<string>;
  const Card = () => {
    now = useDockRead(async () => {
      const next = reads.shift();
      if (next instanceof Error) throw next;
      return next as string;
    }, { on: false, ms: 0, name: "card:test" });
    return null;
  };
  resetStore();
  const root = createRoot(tinyBox());
  flushSync(() => root.render(createElement(Card)));
  for (let i = reads.length; i > 0; i--) { await now.reload(); await Bun.sleep(5); }
  flushSync(() => root.unmount());
  return now;
}

test("stopped by the owner with data: no error, the data and its time stay", async () => {
  const card = await after("rows", down({ hostStoppedByOwner: true }));
  expect(card.fail).toBeNull();
  expect(card.data).toBe("rows");
  expect(card.okAt).toBeGreaterThan(0);
});

test("a host that is down by itself is still a failed check, and so is a stop with nothing read", async () => {
  expect((await after("rows", down({}))).fail).toEqual({ offline: false, message: "host is down" });
  expect((await after(down({ hostStoppedByOwner: true }))).fail).not.toBeNull();
});
