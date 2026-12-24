// A Workspace address that names Central's chat belongs on Central's own page (#490).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { centralRedirect } from "../src/web/lib/central.ts";
import { useCentralRedirect } from "../src/web/lib/chat.page.use.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const ROWS = [{ id: "m1", agent: "manager" }, { id: "c1", central: true as const }];
const to = (hash: string, rows: Parameters<typeof centralRedirect>[1] = ROWS) => centralRedirect(parseHash(hash).params, rows);

test("Central's chat leads to its page, keeping every param but the project", () => {
  expect(to("#/workspace?chat=c1")).toBe("#/central?chat=c1");
  expect(to("#/workspace?root=r&chat=c1&locate=said%3Aa%2F%2Fword&board=1&reopen=1")).toBe("#/central?chat=c1&locate=said%3Aa%2F%2Fword&board=1&reopen=1");
});

test("another chat, no chat, or rows not read yet: stay", () => {
  expect(to("#/workspace?chat=m1")).toBeNull();
  expect(to("#/workspace?root=r")).toBeNull();
  expect(to("#/workspace?chat=c1", [])).toBeNull();
});

test("the Tasks view and the files panel exist only in the Workspace: stay", () => {
  for (const q of ["view=tasks", "tasks=1", "file=a.ts", "entry=e1"]) expect(to(`#/workspace?chat=c1&${q}`)).toBeNull();
});

const realLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
let restore = (): void => undefined;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
  if (realLocation) Object.defineProperty(globalThis, "location", realLocation);
  else delete (globalThis as unknown as Record<string, unknown>).location;
});

test("a Workspace page at Central's address goes to #/central once the rows are known, once", async () => {
  const replaced: string[] = [];
  Object.defineProperty(globalThis, "location", { value: { replace: (h: string) => void replaced.push(h) }, configurable: true, writable: true });
  const params = parseHash("#/workspace?root=r&chat=c1").params;
  let leaving = false;
  function Page({ rows }: { rows: typeof ROWS }) {
    leaving = useCentralRedirect(params, rows);
    return null;
  }
  const root = createRoot(tinyBox());
  const draw = async (rows: typeof ROWS) => { flushSync(() => root.render(<Page rows={rows} />)); await Bun.sleep(10); };
  await draw([]);
  expect([leaving, replaced]).toEqual([false, []]);
  await draw(ROWS);
  await draw([...ROWS]);
  expect([leaving, replaced]).toEqual([true, ["#/central?chat=c1"]]);
  flushSync(() => root.unmount());
});
