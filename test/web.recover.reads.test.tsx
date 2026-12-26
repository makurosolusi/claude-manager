// T-1774: a read that failed while the server was away is asked again by itself, once per resource, and never for a lasting answer.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ActiveChat } from "../src/web/components/workspace.active.tsx";
import { authStatus } from "../src/web/components/workspace.rail.auth.tsx";
import { RefreshBanner } from "../src/web/components/workspace.refresh.tsx";
import { ApiRequestError, useApi } from "../src/web/lib/api.client.ts";
import { useAuth } from "../src/web/lib/claude.auth.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { createRetry, isPassing, RETRY_WAITS_MS } from "../src/web/lib/read.retry.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { useRoots } from "../src/web/lib/workspace.use.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
const ID = "m1";
const AUTH = "/api/claude/auth";
const ROOTS = "/api/workspace/roots";
/** `answers`: what a path says while it works; `fail`: how every read fails, null while the server is up. */
const server = { fail: null as null | (() => Response), asked: [] as string[] };
const away = () => Response.json({ error: "The host is not running" }, { status: 503 });
const answers: Record<string, unknown> = {
  "/api/a": { v: "one" }, [ROOTS]: { roots: [{ id: "r1", name: "Shop", path_display: "/p/shop" }] },
  [AUTH]: { state: "signed-in", method: "claude.ai", checkedAt: "2026-12-26T00:00:00.000Z", login: { state: "idle", url: null } },
  [`/api/managers/${ID}`]: {
    manager: { id: ID, pid: 1, status: "waiting", agent: "claude", cwd: "/work", restarts: [], transcriptPath: "/t", createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" },
    health: [], approvals: [], events: [{ type: "user", uuid: "u1", text: "hello again" }], workers: [],
  },
  [`/api/managers/${ID}/transcript`]: { items: [{ id: "u1", role: "user", text: "hello again" }], before: null },
};
const count = (path: string) => server.asked.filter((p) => p === path).length;

/** The long waits asked for, run by hand: a retry's `setTimeout` is kept here instead of running. */
let waits: { fn: () => void; ms: number }[] = [];
const isWait = (ms: number | undefined) => RETRY_WAITS_MS.includes(ms ?? 0);
let page: Record<string, Set<() => void>> = {};
let quiet: { mockRestore(): void };
let restore = () => {};
let restoreDoc = () => {};
let leave = () => {};

beforeAll(() => {
  restore = installTinyDom();
  Object.defineProperty(Object.getPrototypeOf(tinyBox()), "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  const realObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  const old = [window, document].map((t) => [t, t.addEventListener, t.removeEventListener] as const);
  for (const t of [window, document]) {
    t.addEventListener = ((type: string, fn: () => void) => void (page[type] ??= new Set()).add(fn)) as typeof t.addEventListener;
    t.removeEventListener = ((type: string, fn: () => void) => void page[type]?.delete(fn)) as typeof t.removeEventListener;
  }
  restoreDoc = () => {
    for (const [t, add, remove] of old) Object.assign(t, { addEventListener: add, removeEventListener: remove });
    globalThis.MutationObserver = realObserver;
    Reflect.deleteProperty(Object.getPrototypeOf(tinyBox()) as object, "children");
  };
  quiet = spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => {
  Object.assign(server, { fail: away, asked: [] });
  waits = [];
  page = {};
  show("visible");
  globalThis.WebSocket = class { readyState = 1; send() {} close() {} } as unknown as typeof WebSocket;
  globalThis.fetch = (async (url: string) => {
    const path = String(url).split("?", 1)[0]!;
    if (path === "/api/session") return Response.json({ write: true, token: "t" });
    server.asked.push(path);
    if (server.fail) return server.fail();
    return path in answers ? Response.json(answers[path]) : Response.json({ error: "not in this test" }, { status: 404 });
  }) as unknown as typeof fetch;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (!isWait(ms)) return real.setTimeout(fn, ms, ...rest);
    const wait = { fn, ms: ms! };
    waits.push(wait);
    return wait;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((t: unknown) => {
    if (waits.includes(t as never)) waits = waits.filter((w) => w !== t);
    else real.clearTimeout(t as never);
  }) as typeof clearTimeout;
});
afterEach(async () => {
  leave();
  leave = () => {};
  closeManagersSocket();
  setCurrentLang("en");
  await Bun.sleep(5);
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
});
afterAll(async () => {
  globalThis.fetch = real.fetch;
  globalThis.WebSocket = real.WebSocket;
  await Bun.sleep(30); // React's scheduler looks at `window` once after the last unmount
  quiet.mockRestore();
  restoreDoc();
  restore();
});

const settle = () => Bun.sleep(30);
function show(state: "visible" | "hidden") { Object.assign(document, { visibilityState: state }); }
const fire = async (type: string) => { for (const fn of [...(page[type] ?? [])]) fn(); await settle(); };
/** The wait that is running ends. */
const elapse = async () => { const [w] = waits.splice(0, 1); w!.fn(); await settle(); };
function mount(node: ReactNode) {
  const box = tinyBox();
  const root = createRoot(box);
  flushSync(() => root.render(node));
  leave = () => flushSync(() => root.unmount());
  return { box, draw: (next: ReactNode) => flushSync(() => root.render(next)) };
}

test("which failures pass by themselves", () => {
  const of = (status: number, unanswered = false) => isPassing(new ApiRequestError("/api/a", status, "x", unanswered));
  expect([502, 503, 504].map((s) => of(s))).toEqual([true, true, true]);
  expect([400, 401, 403, 404, 500].map((s) => of(s))).toEqual([false, false, false, false, false]);
  expect(of(500, true)).toBe(true);
  expect(isPassing(new Error("GET /api/a failed: network error (Failed to fetch)"))).toBe(true);
  expect(isPassing(new ManagersApiError("GET", "/api/managers/m1", 0, "no answer"))).toBe(true);
  expect(isPassing(null)).toBe(false);
});

test("the waits grow to 30 s and start over after a success", () => {
  let asked = 0;
  const retry = createRetry(() => { asked++; });
  const waited: number[] = [];
  for (let i = 0; i < 6; i++) { retry.failed(true); expect(waits).toHaveLength(1); waited.push(waits[0]!.ms); }
  expect(waited).toEqual([2_000, 5_000, 15_000, 30_000, 30_000, 30_000]);
  retry.done();
  expect(waits).toHaveLength(0);
  retry.failed(true);
  expect(waits[0]!.ms).toBe(2_000);
  retry.done();
  expect(asked).toBe(0);
});

describe("a resource read through useApi", () => {
  function Show({ tick = 0 }: { tick?: number }) {
    const s = useApi<{ v: string }>("/api/a", {}, tick);
    return createElement("i", null, `${s.data?.v ?? ""}${s.error ? "!" : ""};`);
  }
  const three = (tick = 0) => createElement("div", null, createElement(Show, { tick }), createElement(Show, { tick }), createElement(Show, { tick }));

  test("three readers share one timer and one read per wait; a success clears all three", async () => {
    const { box } = mount(three());
    await settle();
    expect(count("/api/a")).toBe(1);
    for (let i = 2; i <= 4; i++) {
      expect(waits).toHaveLength(1);
      await elapse();
      expect(count("/api/a")).toBe(i);
    }
    expect(box.textContent).toBe("!;!;!;");
    server.fail = null;
    await elapse();
    expect(box.textContent).toBe("one;one;one;");
    expect(waits).toHaveLength(0);
    await fire("focus");
    expect(count("/api/a")).toBe(5);
  });

  test("what was read stays on screen while it is asked again", async () => {
    server.fail = null;
    const { box, draw } = mount(three());
    await settle();
    server.fail = away;
    draw(three(1));
    await settle();
    expect(box.textContent).toBe("one!;one!;one!;");
    await elapse();
    expect(box.textContent).toBe("one!;one!;one!;");
    server.fail = null;
    await elapse();
    expect(box.textContent).toBe("one;one;one;");
  });

  test("focus and online ask at once, and only once while that read is out", async () => {
    mount(three());
    await settle();
    let answer = () => {};
    const gate = new Promise<void>((done) => { answer = done; });
    const plain = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { const res = await plain(url); await gate; return res; }) as unknown as typeof fetch;
    await fire("focus");
    await fire("focus");
    await fire("online");
    expect(count("/api/a")).toBe(2);
    expect(waits).toHaveLength(0);
    answer();
    await settle();
    expect(waits.map((w) => w.ms)).toEqual([5_000]);
  });

  test("a hidden page asks nothing; shown again it asks at once", async () => {
    mount(three());
    await settle();
    show("hidden");
    await fire("visibilitychange");
    expect(waits).toHaveLength(0);
    await fire("online");
    expect(count("/api/a")).toBe(1);
    show("visible");
    await fire("visibilitychange");
    expect(count("/api/a")).toBe(2);
  });

  test("a lasting answer is not asked again, also when it follows a passing one", async () => {
    mount(three());
    await settle();
    server.fail = () => Response.json({ error: "gone" }, { status: 404 });
    await elapse();
    expect(waits).toHaveLength(0);
    await fire("focus");
    expect(count("/api/a")).toBe(2);
  });

  test("nothing is left once nobody shows it", async () => {
    mount(three());
    await settle();
    expect(waits).toHaveLength(1);
    leave();
    leave = () => {};
    await settle();
    expect(waits).toHaveLength(0);
    expect([...(page.focus ?? [])]).toEqual([]);
  });
});

describe("the chat page after a restart", () => {
  const chat = () => createElement(ActiveChat, { id: ID, root: undefined, divisions: [], changes: { entries: [], byTurn: () => undefined, upsert: () => {} } as never, onOpenChanges: () => {} });

  test("the centre card says it in plain words and goes away by itself", async () => {
    const { box } = mount(chat());
    await settle();
    expect(box.textContent).toContain("Can't reach the server right now");
    expect(box.textContent).toContain("Trying again by itself.");
    expect(box.textContent).toContain("Try again");
    expect(box.textContent).not.toContain("/api/managers");
    expect(markupOf(box)).toContain(`title="GET /api/managers/${ID} failed (503): The host is not running"`);
    server.fail = null;
    await fire("focus");
    expect(box.textContent).not.toContain("Can't reach the server");
    expect(box.textContent).toContain("hello again");
  });

  test("it also goes without a focus, and speaks Indonesian", async () => {
    setCurrentLang("id");
    const { box } = mount(chat());
    await settle();
    expect(box.textContent).toContain("Server belum bisa dihubungi");
    server.fail = null;
    for (const w of waits.filter((x) => x.ms === RETRY_WAITS_MS[0])) w.fn();
    await settle();
    expect(box.textContent).toContain("hello again");
  });

  test("an error the server gave a reason for keeps its words and is not asked again", async () => {
    server.fail = () => Response.json({ error: "state file is damaged" }, { status: 500 });
    const { box } = mount(chat());
    await settle();
    expect(box.textContent).toContain("Something went wrong");
    expect(box.textContent).toContain("state file is damaged");
    const before = count(`/api/managers/${ID}`);
    await fire("focus");
    expect(count(`/api/managers/${ID}`)).toBe(before);
  });

  test("the project list strip goes away by itself", async () => {
    let reload = () => {};
    const Strip = () => {
      const r = useRoots();
      reload = r.reload;
      return createElement("div", null, r.roots?.map((x) => x.name).join(), r.refreshError && createElement(RefreshBanner, { list: "projects", error: r.refreshError, onRetry: r.reload }));
    };
    server.fail = null;
    const { box } = mount(createElement(Strip));
    await settle();
    server.fail = away;
    flushSync(() => reload());
    await settle();
    expect(box.textContent).toContain("ShopCould not refresh the project list.");
    server.fail = null;
    await elapse();
    expect(box.textContent).toBe("Shop");
  });

  test("the sign-in line goes from Unknown to signed in by itself", async () => {
    const Line = () => createElement("i", null, authStatus(useAuth()).text);
    const { box } = mount(createElement(Line));
    await settle();
    expect(box.textContent).toBe("Unknown · Check now");
    await elapse();
    expect(waits.map((w) => w.ms)).toEqual([5_000]);
    server.fail = null;
    await elapse();
    expect(box.textContent).toBe("Signed in to Claude");
    expect(count(AUTH)).toBe(3);
    expect(waits).toHaveLength(0);
  });
});
