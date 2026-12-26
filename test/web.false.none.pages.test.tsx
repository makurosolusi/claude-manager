// No page says "nothing" or "idle" about something it has not read (T-1774): the pages beside the header and Home.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { MemoryPage } from "../src/web/pages/memory.page.tsx";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["fetch", "location", "localStorage"] as const;
let real: (readonly [string, PropertyDescriptor | undefined])[] = [];
let restore = (): void => undefined;
let root: Root | null = null;
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
/** Every read is refused, with a reason of the server's own, so none is asked again by itself. */
const refused = async () => Response.json({ error: "no" }, { status: 403 });

beforeAll(() => {
  real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  restore = installTinyDom();
  put("fetch", refused);
  put("location", { protocol: "http:", host: "localhost", hostname: "localhost", hash: "" });
  put("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  resetStore();
  put("fetch", refused);
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

const draw = async (node: ReactNode) => {
  const box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(node));
  await Bun.sleep(20);
  return box;
};

test("memory: a failed list read says it could not check, never that there is no memory yet", async () => {
  const box = await draw(<MemoryPage dataVersion={0} />);
  expect(box.textContent).toContain("Couldn't check the project memory.");
  expect(box.textContent).not.toContain("No project memory yet");
});
