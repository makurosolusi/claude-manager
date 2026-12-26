// The Browser card (T-1774): its list is there on the first draw after a page change and after a reload, and it says that no browser
// is open only after a read that said so. Nothing of an address but its site outlives a reload.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useBrowserCard } from "../src/web/components/workspace.dock.browser.tsx";
import { resetStore, seed } from "../src/web/lib/api.store.ts";
import { tabData } from "../src/web/lib/view.tab.allow.ts";
import { dropTab, readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const me = { viewer: "viewer-a", privacy: false };
const OWNED = {
  id: "b-1", url: "https://shop.test/pay/4411?card=99#end", title: "Shop", startedBy: "agent", owner: { callerId: "c1", agent: "manager", task: "Pay the secret bill" },
  control: "agent", attention: "type the code 1234", headed: false, createdAt: 1, lastAction: "click", streamPort: 4100, daemonPid: 77, profile: "bank", pointed: { text: "pointed words" },
};
const SEEN = { id: "b-seen-1", kind: "chrome-debug-port", starter: { agentType: "claude", cwd: "/Users/someone/work/site" }, firstSeen: 1000, program: "Chrome" };

const names = ["sessionStorage", "localStorage", "fetch", "WebSocket", "IntersectionObserver"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const boxes = new Map<string, string>();
/** What GET /api/browser/sessions does now. */
let answer: () => Promise<Response>;
const out = () => new Promise<Response>(() => {});
let restore = () => {};
let quiet: { mockRestore(): void };
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  put("sessionStorage", storage);
  put("localStorage", storage);
  put("WebSocket", class { readyState = 0; send() {} close() {} });
  put("IntersectionObserver", class { observe() {} disconnect() {} });
  put("fetch", (input: unknown) => (String(input).includes("/api/browser/sessions") ? answer() : out()));
  quiet = spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => { boxes.clear(); readTab(me); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  quiet.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

interface Node { nodeName: string; childNodes: Node[]; textContent: string; getAttribute?(k: string): string | null }
let box: Node;
function Card() {
  const { meta, facts, body } = useBrowserCard(true, "c1");
  return <><p>{`meta=${meta} content=${facts.content}`}</p>{body}</>;
}
const draw = () => { const b = tinyBox(); box = b as unknown as Node; root = createRoot(b); flushSync(() => root!.render(<Card />)); };
function close() { flushSync(() => root?.unmount()); root = null; }
const reload = () => { close(); writeTab(); resetStore(); seed(readTab(me)); };
const all = (n: Node, tag: string): Node[] => [...(n.nodeName.toLowerCase() === tag ? [n] : []), ...n.childNodes.flatMap((c) => all(c, tag))];

async function read(sessions: unknown[], seen: unknown[]) {
  answer = async () => Response.json({ sessions, seen });
  draw();
  await Bun.sleep(20);
  answer = out;
}

test("shown again after a page change, the list is there with the read still out", async () => {
  await read([OWNED], [SEEN]);
  const was = box.textContent;
  expect(was).toContain("Shop · shop.test");
  close();
  await Bun.sleep(5);
  draw();
  expect(box.textContent).toContain("Shop · shop.test");
  expect(all(box, "li")).toHaveLength(2);
  expect(box.textContent).not.toContain("No browsers open");
});

test("after a reload the same rows stand there, claim nothing about now and start nothing", async () => {
  await read([OWNED], [SEEN]);
  const rows = all(box, "li").length;
  reload();
  draw();
  expect(all(box, "li")).toHaveLength(rows);
  expect(box.textContent).toContain("Shop · shop.test");
  expect(box.textContent).toContain("meta=2 browsers content=true");
  expect(box.textContent).not.toMatch(/Waits for you|No browsers open|Open\b/);
  const buttons = all(box, "button").filter((b) => /^(Take over|Stop|More actions)/.test(b.getAttribute?.("aria-label") ?? ""));
  expect(buttons.length).toBeGreaterThan(2);
  expect(buttons.filter((b) => b.getAttribute?.("disabled") == null)).toEqual([]);
});

test("the tab's copy has the site and the title, and no address, port, words or path", async () => {
  await read([{ ...OWNED, url: "https://user:pw@shop.test/pay/4411?card=99#end" }], [SEEN]);
  close();
  writeTab();
  const copy = boxes.get(TAB_KEY)!;
  expect(copy).toContain("https://shop.test");
  for (const secret of ["4411", "card=99", "user:pw", "Pay the secret", "1234", "4100", "daemonPid", "bank", "pointed", "/Users/someone"]) expect(copy).not.toContain(secret);
  expect(tabData("card:browsers", { sessions: "x" })).toBeUndefined();
  expect(tabData("card:browsers", { sessions: [{ ...OWNED, url: "data:text,words" }], seen: [] })).toMatchObject({ sessions: [{ url: "" }] });
});

test("until a read said so it never says that no browser is open", async () => {
  answer = out;
  draw();
  expect(box.textContent).toContain("Not checked yet");
  expect(box.textContent).not.toMatch(/No browsers open|None open/);
  close();
  await read([], []);
  expect(box.textContent).toContain("No browsers open");
  reload();
  draw();
  expect(box.textContent).toContain("Not checked yet");
  expect(box.textContent).not.toMatch(/No browsers open|None open/);
});

test("a failed first read says that, not that no browser is open", async () => {
  answer = async () => Response.json({ error: "broken" }, { status: 500 });
  draw();
  await Bun.sleep(20);
  expect(box.textContent).toContain("Couldn't check the browsers");
  expect(box.textContent).not.toMatch(/No browsers open|None open/);
});
