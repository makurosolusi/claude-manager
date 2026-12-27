// One "Reconnecting…" on each page while the line is lost, the same words when only its socket is down, and nothing on a blink
// (docs/plans/calm-connection-t2047.md A, B). The status bar and the top bar's chip are in web.line.test.tsx.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ManagersView, type ManagersViewState } from "../src/web/components/managers.view.tsx";
import { resetStore, type Entry } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { fill } from "../src/web/lib/first.draw.ts";
import { line, SIGN_AFTER_MS, useSocketLine, type LineView } from "../src/web/lib/line.ts";
import { resetManagerRows } from "../src/web/lib/managers.list.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { BrowserPage } from "../src/web/pages/browser.page.tsx";
import { FIRST_NEWS_MS } from "../src/web/lib/system.status.ts";
import { CentralPage } from "../src/web/pages/central.page.tsx";
import { ManagerSessionPage } from "../src/web/pages/manager.session.page.tsx";
import { WorkspacePage } from "../src/web/pages/workspace.page.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const LONG = "Fix the cart and every page that leads to it, on phones as well as on wide screens";
const ROOT = { id: "/p", name: "Shop", path_display: "~/p" };
const row = { id: "m1", cwd: "/p", name: LONG, agent: "manager", mode: "chat", status: "waiting", pid: null, createdAt: "2026-12-26T10:00:00.000Z", restarts: [], transcriptPath: null };
const entry = (url: string, data: unknown): Entry => ({ url, path: url.split("?", 1)[0]!, data, okAt: Date.now() });
const LISTS = [entry("/api/workspace/roots", { roots: [ROOT] }), entry("/api/managers", { managers: [row], others: [], max: 5 })];
const CHAT = entry("cm:chat:m1", { rows: [{ id: "u1", role: "user", text: "turn 1", toolIds: [] }] });
const props = { since: "", range: "30d", dataVersion: 0, params: new URLSearchParams(), tiers: undefined as never, roles: undefined as never } as const;

/** A socket the test opens and drops; each page makes its own through the global class. */
class Wire {
  static all: Wire[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor() { Wire.all.push(this); }
  send() {}
  close() {}
  recv(frame: object) { flushSync(() => this.onmessage?.({ data: JSON.stringify(frame) })); }
  up() { this.readyState = 1; this.onopen?.(); this.recv({ type: "ready" }); }
  drop() { this.readyState = 3; flushSync(() => this.onclose?.({ code: 1006 })); }
}

let restore = () => {};
let undoProto = () => {};
const old = { fetch: globalThis.fetch, socket: globalThis.WebSocket, observer: globalThis.MutationObserver, storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };
const open: ((res: Response) => void)[] = [];
const draws: (() => void)[] = [];
let view: ReturnType<typeof spyOn<typeof line, "view">>;
let watch: ReturnType<typeof spyOn<typeof line, "on">>;
const watchers = new Set<() => void>();
const say = (next: LineView) => { view.mockReturnValue(next); flushSync(() => watchers.forEach((cb) => cb())); };

beforeAll(() => {
  restore = installTinyDom();
  const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  // What stands over the message box looks at its children; `closest` may have been taken away by another test file.
  const more = { children: { configurable: true, get(this: Node) { return this.childNodes; } }, closest: { configurable: true, writable: true, value: () => null } };
  const added = (["children", "closest"] as const).filter((k) => !(k in proto));
  for (const k of added) Object.defineProperty(proto, k, more[k]);
  undoProto = () => { for (const k of added) delete proto[k]; };
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  Object.assign(window.location, { hostname: "localhost", replace: () => {} });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 } });
  globalThis.WebSocket = Wire as unknown as typeof WebSocket;
  // Reads wait, as they do while the line is lost.
  globalThis.fetch = ((input: string | URL | Request) => String(input).startsWith("/api/session")
    ? Promise.resolve(Response.json({ token: "test-only", write: true })) : new Promise<Response>((resolve) => open.push(resolve))) as typeof fetch;
});
beforeEach(() => {
  resetStore();
  resetManagerRows();
  closeManagersSocket();
  Wire.all = [];
  view = spyOn(line, "view").mockReturnValue({ lost: false });
  watch = spyOn(line, "on").mockImplementation((cb) => { watchers.add(cb); return () => void watchers.delete(cb); });
});
/** Fails the reads still open, so none is left running for the next test file. */
async function settle() {
  for (let round = 0; open.length && round < 20; round++) {
    for (const answer of open.splice(0)) answer(Response.json({ error: "busy" }, { status: 500 }));
    await Bun.sleep(5);
  }
}
afterEach(async () => {
  for (const leave of draws.splice(0)) leave();
  await settle();
  fill([]);
  view.mockRestore();
  watch.mockRestore();
});
afterAll(async () => {
  closeManagersSocket();
  await settle();
  resetStore();
  resetSession();
  await Bun.sleep(20); // React's own scheduler still looks at `window` once after the last unmount
  globalThis.fetch = old.fetch;
  globalThis.WebSocket = old.socket;
  globalThis.MutationObserver = old.observer;
  delete (window.location as { replace?: unknown }).replace;
  undoProto();
  restore();
  if (old.storage) Object.defineProperty(globalThis, "localStorage", old.storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

function draw(node: ReactNode) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(node));
  draws.push(() => flushSync(() => root.unmount()));
  /** Header row of the Workspace, where the chip stands. */
  const header = () => {
    const at = (n: Node): Node | undefined => (n.nodeName === "HEADER" ? n : [...n.childNodes].map(at).find(Boolean));
    return markupOf({ childNodes: [at(box)] } as unknown as HTMLElement);
  };
  return { html: () => markupOf(box), header, render: (next: ReactNode) => flushSync(() => root.render(next)) };
}
/** The signs drawn, by their words between tags. */
const signs = (html: string) => (html.match(/>[^<]*Reconnecting…[^<]*</g) ?? []).length;
const lasts = () => Bun.sleep(SIGN_AFTER_MS + 100);
const blink = () => Bun.sleep(SIGN_AFTER_MS / 3);

test("the shared socket reconnects at the end of each shown loss, and on nothing else", () => {
  let retries = 0;
  let onDrop = (_: { up: boolean }) => {};
  const lose = spyOn(line, "lose").mockImplementation(() => {});
  const socket = { on: (_: string, cb: typeof onDrop) => { onDrop = cb; return () => {}; }, retryNow: () => { retries++; } };
  const App = () => { useSocketLine(socket); return null; };
  try {
    draw(<App />);
    flushSync(() => {});
    onDrop({ up: false }); // an ordinary drop asks about the line and keeps the backoff
    expect([lose.mock.calls.length, retries]).toEqual([1, 0]);
    say({ lost: true });
    expect(retries).toBe(0);
    say({ lost: false, backAt: 5_000 });
    expect(retries).toBe(1);
    say({ lost: true, backAt: 5_000 });
    expect(retries).toBe(1);
    say({ lost: false, backAt: 9_000 });
    expect(retries).toBe(2);
  } finally {
    lose.mockRestore();
  }
});

test("a manager's own page: once while the line is lost, also over its skeleton; a blink of the socket shows nothing", async () => {
  const loading = draw(<ManagerSessionPage id="m1" {...props} />);
  expect(signs(loading.html())).toBe(0);
  say({ lost: true });
  expect(signs(loading.html())).toBe(1);
  say({ lost: false });
  draws.pop()!();

  fill([...LISTS, CHAT]);
  const page = draw(<ManagerSessionPage id="m1" {...props} />);
  await Bun.sleep(10);
  expect(page.html()).toContain("turn 1");
  Wire.all.at(-1)!.up();
  Wire.all.at(-1)!.drop();
  await blink();
  expect(signs(page.html())).toBe(0);
  await lasts();
  expect(signs(page.html())).toBe(1); // only the socket is down
  say({ lost: true });
  expect(signs(page.html())).toBe(1); // both: still once
});

/** From lg on, where the status bar stands. */
function atLg() {
  const narrow = globalThis.matchMedia;
  globalThis.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;
  Object.defineProperty(globalThis, "innerWidth", { configurable: true, value: 1280 });
  draws.unshift(() => { globalThis.matchMedia = narrow; Reflect.deleteProperty(globalThis, "innerWidth"); });
}
/** A return so long ago that `left` ms remain of the time the status bar may still say it. */
const backWith = (left: number): LineView => ({ lost: false, backAt: Date.now() - FIRST_NEWS_MS + left });

for (const [name, page] of [
  ["a manager's own page", <ManagerSessionPage id="m1" {...props} />],
  ["the Workspace's chat", <WorkspacePage params={new URLSearchParams("root=%2Fp&chat=m1")} />],
] as const) {
  test(`${name} from lg on: the status bar alone says a lost line, the page only a socket that is down by itself`, async () => {
    atLg();
    fill(LISTS);
    const loading = draw(page);
    await Bun.sleep(10);
    expect(loading.html()).not.toContain("turn 1");
    say({ lost: true });
    expect(signs(loading.html())).toBe(0);
    say({ lost: false });
    draws.pop()!();

    fill([...LISTS, CHAT]);
    const chat = draw(page);
    await Bun.sleep(10);
    expect(chat.html()).toContain("turn 1");
    Wire.all.at(-1)!.up();
    Wire.all.at(-1)!.drop();
    await lasts();
    expect(signs(chat.html())).toBe(1); // the line is fine: the bar does not say it
    say({ lost: true });
    expect(signs(chat.html())).toBe(0);
  });

  test(`${name} from lg on: nothing flashes after the return while the socket is still away, and a socket that stays away is said in the end`, async () => {
    atLg();
    fill([...LISTS, CHAT]);
    const chat = draw(page);
    await Bun.sleep(10);
    Wire.all.at(-1)!.up();
    Wire.all.at(-1)!.drop();
    say({ lost: true });
    say(backWith(SIGN_AFTER_MS + 200));
    expect(signs(chat.html())).toBe(0);
    await lasts(); // as long as a drop alone would need
    expect(signs(chat.html())).toBe(0);
    await Bun.sleep(300);
    expect(signs(chat.html())).toBe(0);
    await lasts();
    expect(signs(chat.html())).toBe(1);
  });
}

test("Central on a phone before its chat is known: one chip in its header, gone with the loss; a chat's strip takes over", async () => {
  const page = draw(<CentralPage params={new URLSearchParams()} />);
  await Bun.sleep(10);
  expect(signs(page.html())).toBe(0);
  say({ lost: true });
  expect(signs(page.html())).toBe(1);
  expect(page.header()).toMatch(CHIP);
  say({ lost: false, backAt: 1 });
  expect(signs(page.html())).toBe(0);
  draws.pop()!();

  fill([LISTS[0]!, entry("/api/managers", { managers: [{ ...row, central: true }], others: [], max: 5 })]);
  const chat = draw(<CentralPage params={new URLSearchParams("chat=m1")} />);
  await Bun.sleep(10);
  say({ lost: true });
  expect(signs(chat.html())).toBe(1);
  expect(signs(chat.header())).toBe(0);
});

test("the Managers page: silent while the shell says the line is lost; its own words when only the socket is down", async () => {
  const live = (connected: boolean): ManagersViewState["live"] => ({ data: { managers: [row as never], others: [], max: 3 }, error: undefined, loading: false, connected, summaries: {}, health: {}, reload: () => {} });
  const node = (connected: boolean) => <ManagersView live={live(connected)} canWrite readOnly={false} hostBusy={false} busyId={null} otherFail={null} onStartHost={() => {}} onNew={() => {}} onContinue={() => {}} />;
  const note = (html: string) => /<span class="([^"]*)"><svg[^>]*lucide-radio[^>]*>(?:<[^>]*>)*([^<]+)</i.exec(html)!.slice(1);
  const page = draw(node(true));
  await Bun.sleep(5);
  page.render(node(false));
  await blink();
  expect(signs(page.html())).toBe(0);
  expect(note(page.html())[1]).toStartWith("Live ·");
  await lasts();
  expect(signs(page.html())).toBe(1);
  expect(note(page.html())[1]).toBe("Live updates paused");
  say({ lost: true });
  expect(signs(page.html())).toBe(0);
  expect(page.html()).not.toContain("paused");
  expect(note(page.html())[0]).toContain("invisible"); // it neither says "Live" nor moves the row
  say({ lost: false, backAt: 1 });
  expect(signs(page.html())).toBe(0); // the socket gets its time to come back
  page.render(node(true));
  await lasts();
  expect(signs(page.html())).toBe(0);
  expect(note(page.html())[0]).not.toContain("invisible");
});

test("the Browser page: the same", async () => {
  const page = draw(<BrowserPage />);
  await Bun.sleep(10);
  await lasts();
  expect(signs(page.html())).toBe(0); // a first connect still being made
  const feed = Wire.all.at(-1)!;
  feed.up();
  feed.recv({ type: "bevent", sessions: [] });
  feed.drop();
  await blink();
  expect(signs(page.html())).toBe(0);
  say({ lost: true });
  await lasts();
  expect(signs(page.html())).toBe(0);
  Wire.all.at(-1)!.drop(); // the try made meanwhile fails too: the next one waits 2 s
  const tries = Wire.all.length;
  say({ lost: false, backAt: Date.now() });
  await Bun.sleep(10);
  expect(Wire.all.length).toBe(tries + 1); // at once, not at the end of its wait
  await lasts();
  expect(signs(page.html())).toBe(0);
  Wire.all.at(-1)!.up();
  expect(signs(page.html())).toBe(0);
}, 10_000);

test("the Browser page says it when only its socket is down", async () => {
  const page = draw(<BrowserPage />);
  await Bun.sleep(10);
  const feed = Wire.all.at(-1)!;
  feed.up();
  feed.recv({ type: "bevent", sessions: [] });
  feed.drop();
  await lasts();
  expect(signs(page.html())).toBe(1);
  Wire.all.at(-1)!.up();
  expect(signs(page.html())).toBe(0);
});

const CHIP = /<span[^>]* class="[^"]*flex-none lg:hidden[^"]*"[^>]*><span[^>]* class="[^"]*bg-tone-warning-bg[^"]*"[^>]* role="status">/i;

test("the Workspace without a chat: one chip in its header, only below lg, gone with the loss", async () => {
  fill(LISTS);
  const page = draw(<WorkspacePage params={new URLSearchParams("root=%2Fp")} />);
  await Bun.sleep(10);
  expect(signs(page.html())).toBe(0);
  say({ lost: true });
  expect(signs(page.html())).toBe(1);
  expect(page.header()).toMatch(CHIP);
  say({ lost: false, backAt: 1 });
  expect(signs(page.html())).toBe(0);
});

test("the Workspace with a chat open: the chat's strip only, also while the chat is still being read", async () => {
  fill(LISTS);
  const page = draw(<WorkspacePage params={new URLSearchParams("root=%2Fp&chat=m2")} />);
  await Bun.sleep(10);
  say({ lost: true });
  expect(signs(page.html())).toBe(1);
  expect(signs(page.header())).toBe(0);
  draws.pop()!();

  fill([...LISTS, CHAT]);
  const chat = draw(<WorkspacePage params={new URLSearchParams("root=%2Fp&chat=m1")} />);
  await Bun.sleep(10);
  expect(chat.html()).toContain("turn 1");
  expect(signs(chat.html())).toBe(1);
  expect(signs(chat.header())).toBe(0);
  chat.render(<WorkspacePage params={new URLSearchParams("root=%2Fp&chat=m1&view=requests")} />);
  expect(signs(chat.html())).toBe(1); // another view stands over the chat: the chip takes over
  expect(signs(chat.header())).toBe(1);
});
