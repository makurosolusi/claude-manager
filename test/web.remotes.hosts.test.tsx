import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { NodeSummary } from "../src/nodes/nodes.view.types.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { REMOTES_SAY } from "../src/web/lib/remotes.words.ts";
import { RemotesPage } from "../src/web/pages/remotes.page.tsx";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const node: NodeSummary = { name: "build-box", alias: "bb", state: "ok", online: true, version: "1.4.0", protocol: 1, mismatch: false, lastSeenAt: 0, lastError: null, unacked: 0, blockers: 0, asks: 0, remote: null };
const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | undefined;

beforeAll(() => {
  restore = installTinyDom();
  // The page's toaster adds its region to the body.
  Object.assign(document.body, { append: (el: Node) => void document.body.appendChild(el) });
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  globalThis.fetch = realFetch;
  resetStore();
  resetSession();
});
afterAll(() => restore());

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
}

/** The page over one remote; `hosts` answers the request for the ssh config's names. */
async function open(hosts: () => Response) {
  const asked: string[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const path = String(url);
    if (path === "/api/session") return Response.json({ token: "t", write: true, local: true });
    if (path === "/api/remotes/_hosts") { asked.push("hosts"); return hosts(); }
    if (path === "/api/remotes/_test") { asked.push(`test ${String(init?.body)}`); return Response.json({ ok: false, status: "unreachable", message: "no route" }); }
    if (path === "/api/nodes") return Response.json({ nodes: [node] });
    return new Response(null, { status: 503 });
  }) as typeof fetch;
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(createElement(RemotesPage, { dataVersion: 0 })));
  await until(() => markupOf(box).includes("build-box"));
  return { box, asked };
}

const addRemote = async (box: HTMLElement) => {
  await until(() => markupOf(box).includes(REMOTES_SAY().add));
  press(box, REMOTES_SAY().add);
};

describe("Remotes asks for the ssh host names", () => {
  test("only once the add wizard is open, then offers each as a button that tests it", async () => {
    const { box, asked } = await open(() => Response.json({ hosts: ["web-1", "db-2"] }));
    await Bun.sleep(30);
    expect(asked).toEqual([]);
    await addRemote(box);
    await until(() => markupOf(box).includes("db-2"));
    expect(asked).toEqual(["hosts"]);
    press(box, "web-1");
    await until(() => asked.length === 2);
    expect(asked[1]).toBe(`test ${JSON.stringify({ alias: "web-1" })}`);
  });

  for (const [name, answer] of [["an empty list", () => Response.json({ hosts: [] })], ["a failed request", () => Response.json({ error: "boom" }, { status: 500 })]] as const) {
    test(`with ${name} the wizard is as before: the address is typed, nothing is said`, async () => {
      const { box, asked } = await open(answer);
      await addRemote(box);
      await until(() => asked.length === 1);
      await Bun.sleep(30);
      const out = markupOf(box);
      expect(out).toContain("Test connection");
      expect(out).toContain("<INPUT");
      expect(out).not.toContain(REMOTES_SAY().hosts);
      // The open card's own requests fail here; none of the messages is about the names.
      expect(out).not.toMatch(/boom|_hosts/);
    });
  }
});
