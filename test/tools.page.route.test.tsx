import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { openDb } from "../src/db/db.schema.ts";
import { toolsModule } from "../src/server/tools.api.ts";
import { seenPath } from "../src/tools/tools.seen.store.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ToolsPage } from "../src/web/pages/tools.page.tsx";
import { BASE, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const home = useTempHome();
const realFetch = globalThis.fetch;
let restore = () => {};
let root: Root | undefined;

beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => {
  flushSync(() => root?.unmount());
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  globalThis.fetch = realFetch;
  resetStore();
  resetSession();
  restore();
});

test("the page's own request to mark the tools as seen passes the real route", async () => {
  mkdirSync(home.app, { recursive: true });
  const db = openDb(join(home.app, "data.db"));
  const puts: number[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const target = new URL(String(url), BASE);
    if (target.pathname === "/api/session") return Response.json({ token: TOKEN });
    if (!target.pathname.startsWith("/api/tools")) return Response.json({ on: false });
    if (init?.method !== "PUT") return toolsModule.read(db, target)!;
    const headers = new Headers(init.headers);
    headers.set("origin", BASE); // the browser adds it
    const res = await toolsModule.write(new Request(target, { ...init, headers }), db, target.pathname, RW, PORT);
    puts.push(res.status);
    return res;
  }) as typeof fetch;
  resetStore();
  resetSession();
  root = createRoot(tinyBox());
  flushSync(() => root!.render(createElement(ToolsPage, { dataVersion: 0, params: new URLSearchParams() })));
  for (let i = 0; i < 100 && !puts.length; i++) await Bun.sleep(20);
  expect(puts).toEqual([200]);
  expect(await Bun.file(seenPath()).exists()).toBe(true);
});
