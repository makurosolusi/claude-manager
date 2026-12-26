// Central's own page (#490): how it finds or starts its one chat, what stands there meanwhile, and the frame around it.
import { afterAll,afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { RAIL_KEY, WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import type { WriteStatus } from "../src/web/lib/agent.write.ts";
import { subscribeManagerRows, type StoreRows } from "../src/web/lib/managers.list.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { CentralWaiting, OVERVIEW_KEY, useCentralChat } from "../src/web/pages/central.page.tsx";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

const saved = new Map<string, string>();
let replaced: string[] = [];
const names = ["fetch", "location", "localStorage", "matchMedia", "innerWidth"] as const;
let real: (readonly [string, PropertyDescriptor | undefined])[] = [];
let restore = (): void => undefined;
let root: Root | null = null;
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

beforeAll(() => {
  real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  restore = installTinyDom();
});
beforeEach(() => {
  saved.clear();
  replaced = [];
  put("fetch", async () => Response.json({ error: "not served in this test" }, { status: 404 }));
  put("location", { protocol: "http:", host: "localhost", hostname: "localhost", hash: "#/central", replace: (to: string) => void replaced.push(to) });
  put("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) });
  put("innerWidth", 1400);
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  setCurrentLang("en");
});
afterAll(async () => {
  closeManagersSocket(); // the header's menus opened it
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
  restore();
  for (const [name, d] of real) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete (globalThis as unknown as Record<string, unknown>)[name];
  }
});

const settle = () => Bun.sleep(10);
const draw = async (node: ReactNode) => {
  root ??= createRoot(box);
  flushSync(() => root!.render(node));
  await settle();
};
let box = tinyBox();
beforeEach(() => { box = tinyBox(); });

/** One good read of the shared list: a file that ran earlier may have left it saying its last read failed. */
beforeEach(async () => {
  const off = subscribeManagerRows({ on: () => () => {} } as never, () => {}, { fetchRows: async () => [], doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear() {} } });
  await settle();
  off();
});

const central = (id: string) => ({ id, central: true }) as unknown as ManagerRow;
const other = { id: "m1" } as unknown as ManagerRow;

interface Given { rows: StoreRows; chat?: string; status?: WriteStatus }
let seen: ReturnType<typeof useCentralChat>;
let asks = 0;
let answer: () => Promise<ManagerRecord>;
const ensure = () => { asks++; return answer(); };
beforeEach(() => { asks = 0; answer = async () => ({ id: "c-new" }) as ManagerRecord; });

function Page({ rows, chat, status = "write" }: Given) {
  seen = useCentralChat(rows, chat, status, ensure);
  return seen.id ? <p>chat {seen.id}</p> : <CentralWaiting rows={rows} failure={seen.failure} readOnly={status === "read-only"} onRetry={seen.retry} />;
}
const open = (given: Given) => draw(<Page {...given} />);

test("an absent Central is started once and the address is replaced with its id", async () => {
  await open({ rows: [other] });
  await open({ rows: [other] });
  await open({ rows: [other] });
  expect(asks).toBe(1);
  expect(seen.id).toBe("c-new");
  expect(replaced).toEqual(["#/central?chat=c-new"]);
});

test("a listed Central is never started", async () => {
  await open({ rows: [other, central("c1")] });
  expect(asks).toBe(0);
  expect(box.textContent).toBe("chat c1");
  expect(replaced).toEqual(["#/central?chat=c1"]);
});

test("a stale chat id is replaced with today's Central", async () => {
  put("location", { ...location, hash: "#/central?chat=gone", replace: (to: string) => void replaced.push(to) });
  await open({ rows: [central("c2")], chat: "gone" });
  expect(replaced).toEqual(["#/central?chat=c2"]);
  expect(asks).toBe(0);
});

test("a stopped service shows one Start button and no retry under it; starting asks again", async () => {
  put("fetch", async (url: string) => Response.json(url === "/api/session" ? { token: "t" } : {}));
  answer = () => Promise.reject(new FilesError("POST", "/api/central", 503, "no socket", "host-down"));
  await open({ rows: [] });
  expect(box.textContent!.split("Start Claude")).toHaveLength(2);
  expect(box.textContent).not.toContain("Try again");
  expect(box.textContent).toContain("no socket");
  answer = async () => ({ id: "c-new" }) as ManagerRecord;
  flushSync(() => press(box, "Start Claude"));
  await Bun.sleep(30);
  expect(asks).toBe(2);
  expect(box.textContent).toBe("chat c-new");
});

test("a fresh tab whose list read fails asks the host and says it is down, no endless skeleton", async () => {
  answer = () => Promise.reject(new FilesError("POST", "/api/central", 503, "no socket", "host-down"));
  await open({ rows: null });
  expect(asks).toBe(0); // not read yet
  let read = async (): Promise<ManagerRow[]> => { throw new Error("host down"); };
  let up = (_: object) => {};
  const socket = { on: (type: string, fn: typeof up) => { if (type === "connection") up = fn; return () => {}; } } as never;
  const off = subscribeManagerRows(socket, () => {}, { fetchRows: () => read(), doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} }, timers: { set: () => 0, clear() {} } });
  await settle();
  expect(asks).toBe(1);
  expect(box.textContent).toContain("Start Claude");
  expect(box.textContent).toContain("no socket");
  read = async () => [];
  up({ up: true });
  await settle();
  off();
});

test("another failure shows the problem card, and its retry asks again", async () => {
  answer = () => Promise.reject(new Error("no room"));
  await open({ rows: [] });
  expect(box.textContent).toContain("no room");
  expect(asks).toBe(1);
  answer = async () => ({ id: "c-new" }) as ManagerRecord;
  flushSync(() => press(box, "Try again"));
  await settle();
  expect(asks).toBe(2);
  expect(box.textContent).toBe("chat c-new");
});

test("read-only with no Central says so and never starts it, in both languages", async () => {
  await open({ rows: [], status: "read-only" });
  expect(box.textContent).toContain("This dashboard is read-only and Central has not started yet.");
  setCurrentLang("id");
  await open({ rows: [], status: "read-only" });
  expect(box.textContent).toContain("Dashboard ini hanya bisa dibaca dan Central belum berjalan.");
  expect(asks).toBe(0);
});

test("nothing is started while the write status is still loading", async () => {
  await open({ rows: [], status: "loading" });
  expect(asks).toBe(0);
  await open({ rows: [], status: "write" });
  expect(asks).toBe(1);
});

test("a failed list read keeps the chat on screen", async () => {
  await open({ rows: [central("c1")] });
  await open({ rows: null, chat: "c1" });
  expect(box.textContent).toBe("chat c1");
  await open({ rows: [], chat: "c1" });
  expect(box.textContent).toBe("chat c1");
  expect(asks).toBe(0);
});

const overview = { label: "Overview", key: OVERVIEW_KEY, count: 3 };
const frame = (railAs?: typeof overview) => (
  <WorkspaceFrame title="Central" newChatHref="#/workspace" open={false} setOpen={() => {}} railAs={railAs} rail={() => createElement("p", null, "rail body")}>
    <p>chat body</p>
  </WorkspaceFrame>
);
const wideScreen = (wide: boolean) => put("matchMedia", () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));

test("on a phone the frame has the overview button with its waiting number and no New chat", () => {
  wideScreen(false);
  const plain = renderToStaticMarkup(frame());
  const out = renderToStaticMarkup(frame(overview));
  expect(plain).toContain('aria-label="New chat"');
  expect(out).not.toContain('aria-label="New chat"');
  expect(out).toContain('aria-label="Overview, 3 waiting"');
  expect(out).toContain(">3</span>");
  setCurrentLang("id");
  expect(renderToStaticMarkup(frame({ ...overview, label: "Ringkasan" }))).toContain('aria-label="Ringkasan, 3 menunggu"');
});

test("the wide pane and its handle carry the overview's name; the Workspace keeps its own", () => {
  wideScreen(true);
  const out = renderToStaticMarkup(frame(overview));
  expect(out).toContain('aria-label="Overview"');
  expect(out).toContain('aria-label="Resize Overview"');
  const plain = renderToStaticMarkup(frame());
  expect(plain).toContain('aria-label="Projects and chats"');
  expect(plain).toContain('aria-label="Resize chats pane"');
  setCurrentLang("id");
  const id = renderToStaticMarkup(frame({ ...overview, label: "Ringkasan" }));
  expect(id).toContain('aria-label="Ringkasan"');
  expect(id).toContain('aria-label="Ubah lebar Ringkasan"');
});

test("hiding the overview is remembered apart and does not hide the Workspace chat list", async () => {
  wideScreen(true);
  // The header's menus look for the popover around them; the tiny page has no `closest`.
  const element = Object.getPrototypeOf(tinyBox()) as { closest?: () => null };
  element.closest = () => null;
  try {
    await draw(frame(overview));
    expect(box.textContent).toContain("rail body");
    flushSync(() => pressLabel(box, "Hide Overview"));
    expect(box.textContent).not.toContain("rail body");
    expect(saved.get(OVERVIEW_KEY)).toBe("hidden");
    expect(saved.has(RAIL_KEY)).toBe(false);
    expect(renderToStaticMarkup(frame())).toContain("rail body");
    expect(renderToStaticMarkup(frame(overview))).not.toContain("rail body");
    flushSync(() => root!.unmount());
    root = null;
  } finally {
    delete element.closest;
  }
});

/** Presses the button named `label`: it holds only an icon, so it cannot be found by its text. */
function pressLabel(from: HTMLElement, label: string): void {
  const find = (n: Node): (() => void) | undefined => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { "aria-label"?: string; onClick?: () => void } | undefined;
    if (props?.["aria-label"] === label && props.onClick) return props.onClick;
    for (const c of Array.from(n.childNodes)) { const hit = find(c); if (hit) return hit; }
    return undefined;
  };
  const go = find(from);
  if (!go) throw new Error(`no button is named "${label}"`);
  go();
}
