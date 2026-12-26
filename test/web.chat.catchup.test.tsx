// A chat that was hidden (<Activity>), offline or asleep catches up: no missing turns, no repeats, no answered card, no stale "working".
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Activity } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { CATCH_UP_PAGES, useSessionActions } from "../src/web/components/manager.session.actions.tsx";
import { useCatchUp } from "../src/web/components/manager.session.catchup.tsx";
import { olderThanLive } from "../src/web/components/manager.session.model.tsx";
import { useManagerSession, type SessionData } from "../src/web/components/manager.session.state.tsx";
import { ActiveChat } from "../src/web/components/workspace.active.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { closeManagersSocket, useManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const ID = "m1";
type Msg = { id: string; role: "user"; text: string };
const msg = (n: number): Msg => ({ id: `u${n}`, role: "user", text: `turn ${n}` });
const ev = (n: number) => ({ type: "user", uuid: `u${n}`, text: `turn ${n}` });
const approval = (id: string) => ({ id, managerId: ID, status: "pending", tool: "Bash", input: {}, createdAt: "2026-12-26T00:00:00.000Z" });

/** What the server holds now; a test moves it on while the chat is away. */
let server: { turns: number; ring: number[]; approvals: object[]; asked: number; down: boolean; transcriptDown: boolean; gate: Promise<void> | null };
const json = (body: unknown, status = 200) => Response.json(body, { status });
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  if (url.pathname === "/api/session") return json({ token: "t", write: true });
  if (url.pathname === `/api/managers/${ID}`) {
    await server.gate;
    if (server.down) return json({ error: "no answer" }, 500);
    return json({
      manager: { id: ID, pid: 1, status: "working", agent: "claude", cwd: "/work", restarts: [], transcriptPath: "/t", createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" },
      health: [], approvals: server.approvals, events: server.ring.map(ev), workers: [],
    });
  }
  if (url.pathname === `/api/managers/${ID}/transcript`) {
    server.asked++;
    if (server.transcriptDown) return json({ error: "disk says no" }, 500);
    const end = Number(url.searchParams.get("before") ?? server.turns);
    const start = Math.max(0, end - Number(url.searchParams.get("limit") ?? 50));
    return json({ items: Array.from({ length: end - start }, (_, i) => msg(start + i + 1)), before: start > 0 ? start : null });
  }
  if ((init?.method ?? "GET") !== "GET") return json({});
  // The inbox must answer, else the page takes the host for down.
  if (/approvals|requests/.test(url.pathname)) return json({ items: [], requests: [] });
  return json({ error: "not in this test" }, 500);
}) as unknown as typeof fetch;

let socket: { onmessage: ((e: { data: string }) => void) | null };
const frame = (f: object) => socket.onmessage!({ data: JSON.stringify(f) });
const snapshot = () => frame({ type: "snapshot", managerId: ID, events: server.ring.map(ev) });

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, "location") };
let restore = () => {};
let realObserver: typeof MutationObserver;
beforeAll(() => {
  restore = installTinyDom();
  realObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  Object.defineProperty(Object.getPrototypeOf(tinyBox()), "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  globalThis.fetch = fakeFetch;
  globalThis.WebSocket = class { onopen = null; onmessage = null; onclose = null; readyState = 1; send() {} close() {} constructor() { socket = this; } } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "location", { value: { protocol: "http:", host: "localhost", hash: "" }, configurable: true });
});
afterAll(async () => {
  await Bun.sleep(20);
  resetSession();
  globalThis.fetch = real.fetch;
  globalThis.WebSocket = real.WebSocket;
  globalThis.MutationObserver = realObserver;
  Reflect.deleteProperty(Object.getPrototypeOf(tinyBox()) as object, "children");
  if (real.location) Object.defineProperty(globalThis, "location", real.location);
  else delete (globalThis as { location?: unknown }).location;
  restore();
});

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  closeManagersSocket();
  resetStore();
  server = { turns: 3, ring: [3], approvals: [], asked: 0, down: false, transcriptDown: false, gate: null };
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  closeManagersSocket();
  await Bun.sleep(5);
});

const settle = () => Bun.sleep(40);
let session: SessionData;
let act: ReturnType<typeof useSessionActions>;
let catching: ReturnType<typeof useCatchUp>;
/** What the scroll was told to hold, and whether he reads above the end. */
const reader = { atBottom: true, held: 0, ref: { current: null as HTMLElement | null }, hold: () => { reader.held++; } };
function Page() {
  session = useManagerSession(ID);
  act = useSessionActions(ID);
  catching = useCatchUp(session, act, reader);
  return null;
}
function Shell() {
  useManagersSocket();
  return null;
}
const draw = (mode: "visible" | "hidden") => flushSync(() => root.render(<Activity mode={mode}><Page /></Activity>));
/** Every turn on the page, older pages first, as the chat lists them. */
const rows = () => [...olderThanLive(act.earlier.items, session.view.chat), ...session.view.chat.messages].map((m) => m.id);
const all = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `u${from + i}`);

async function open(): Promise<void> {
  reader.atBottom = true;
  reader.held = 0;
  reader.ref.current = null;
  draw("visible");
  await settle();
  frame({ type: "ready" });
  snapshot();
  await settle();
}
/** Hidden while the server moves on to `turns`, then shown again. */
async function away(turns: number): Promise<void> {
  draw("hidden");
  await settle();
  server.turns = turns;
  server.ring = [turns];
  draw("visible");
}
async function back(): Promise<void> {
  await settle();
  snapshot();
  await settle();
}

describe("catching up after the chat was away", () => {
  test("a snapshot that joins up reads no transcript", async () => {
    await open();
    draw("hidden");
    await settle();
    server.ring = [3, 4];
    server.turns = 4;
    draw("visible");
    await back();
    expect(rows()).toEqual(["u3", "u4"]);
    expect(server.asked).toBe(0);
    expect(session.view.gap).toBeUndefined();
  });

  test("three missed turns come back with no hole and no repeat", async () => {
    await open();
    await away(7);
    await back();
    expect(rows()).toEqual(all(1, 7));
    expect(session.view.gap).toBeUndefined();
  });

  test("more missed than the pages read: no hole, the rest stays behind Load earlier", async () => {
    await open();
    await away(900);
    await back();
    expect(server.asked).toBe(CATCH_UP_PAGES);
    expect(rows()).toEqual(all(401, 900));
    expect(act.earlier.before).toBe(400);
  });

  test("a failed read keeps the rows, says why, and Retry fills them", async () => {
    await open();
    server.transcriptDown = true;
    await away(7);
    await back();
    expect(catching.error).toContain("disk says no");
    expect(rows()).toEqual(["u3", "u7"]);
    server.transcriptDown = false;
    flushSync(() => catching.retry());
    await settle();
    expect(catching.error).toBeNull();
    expect(rows()).toEqual(all(1, 7));
  });

  test("a reader above the end keeps his row", async () => {
    await open();
    const at = (top: number) => ({ top, bottom: top + 10 });
    const row = { id: "u3", getBoundingClientRect: () => at(5) };
    reader.atBottom = false;
    reader.ref.current = { getBoundingClientRect: () => at(0), querySelectorAll: () => [row] } as unknown as HTMLElement;
    await away(200);
    await back();
    expect(rows()).toContain("u3");
    expect(rows()).toEqual(all(rows().length === 200 ? 1 : Number(rows()[0]!.slice(1)), 200));
    expect(reader.held).toBe(1);
  });

  test("open cards stay while the chat is read again; one answered elsewhere then stands answered", async () => {
    server.approvals = [approval("a1"), approval("a2")];
    await open();
    expect(session.approvals.map((a) => a.id)).toEqual(["a1", "a2"]);
    server.approvals = [approval("a2")];
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    await away(3);
    await settle();
    expect(session.fresh).toBe(false);
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "pending"], ["a2", "pending"]]);
    release();
    server.gate = null;
    await back();
    expect(session.fresh).toBe(true);
    expect(session.approvals.map((a) => [a.id, a.status, a.by])).toEqual([["a1", "denied", "elsewhere"], ["a2", "pending", undefined]]);
  });

  test("an answer that arrives while the chat is being read wins over the older read", async () => {
    server.approvals = [approval("a1")];
    await open();
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    await away(3);
    await settle();
    frame({ type: "approval", managerId: ID, approval: approval("a9") });
    frame({ type: "resolved", managerId: ID, approvalId: "a1", decision: "allow", by: "tab" });
    release();
    server.gate = null;
    await settle();
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "allowed"], ["a9", "pending"]]);
  });

  test("host down keeps the rows, and the snapshot after it is back reads the chat again", async () => {
    await open();
    server.down = true;
    await away(3);
    await settle();
    expect(session.problem?.state).toBe("error");
    expect(session.load.state).toBe("ready");
    expect(rows()).toEqual(["u3"]);
    server.down = false;
    await back();
    expect(session.problem).toBeNull();
    expect(session.fresh).toBe(true);
  });

  test("shown again while the link is down: not fresh, and read again once it is back", async () => {
    server.approvals = [approval("a1")];
    // The app around the page keeps the socket while the page is hidden.
    const app = createRoot(tinyBox());
    flushSync(() => app.render(<Shell />));
    await open();
    draw("hidden");
    await settle();
    flushSync(() => (socket as unknown as { onclose: (e: { code: number }) => void }).onclose({ code: 1006 }));
    draw("visible");
    await settle();
    expect(session.fresh).toBe(false);
    expect(session.reconnecting).toBe(true);
    server.approvals = [];
    await Bun.sleep(1300);
    frame({ type: "ready" });
    snapshot();
    await settle();
    expect(session.fresh).toBe(true);
    expect(session.reconnecting).toBe(false);
    expect(session.approvals.map((a) => [a.id, a.status])).toEqual([["a1", "denied"]]);
    flushSync(() => app.unmount());
  });

  test("a failed read is asked again by itself", async () => {
    await open();
    server.down = true;
    await away(3);
    await settle();
    expect(session.problem?.state).toBe("error");
    server.down = false;
    await Bun.sleep(1100);
    expect(session.problem).toBeNull();
    expect(session.fresh).toBe(true);
  });

  test("a lost link in the middle of a turn: no Retry and no 'finished' while it is unknown", async () => {
    const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
    server.ring = [3];
    flushSync(() => root.render(<ActiveChat id={ID} root={undefined} divisions={[]} changes={changes} onOpenChanges={() => {}} />));
    await settle();
    frame({ type: "ready" });
    snapshot();
    await settle();
    frame({ type: "ev", managerId: ID, ev: { type: "message", msgId: "a3", text: "working on it", toolUses: [] } });
    await settle();
    flushSync(() => (socket as unknown as { onclose: (e: { code: number }) => void }).onclose({ code: 1006 }));
    await Bun.sleep(1150);
    expect(box.textContent).not.toContain("finished");
    expect(markupOf(box)).not.toContain('aria-label="Retry"');
  });

  test("a lost link: not fresh until the next snapshot is read", async () => {
    await open();
    expect(session.fresh).toBe(true);
    frame({ type: "ready" });
    flushSync(() => (socket as unknown as { onclose: (e: { code: number }) => void }).onclose({ code: 1006 }));
    await settle();
    expect(session.fresh).toBe(false);
    expect(rows()).toEqual(["u3"]);
  });
});

describe("the chat page while it catches up", () => {
  const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
  const chat = (mode: "visible" | "hidden") => flushSync(() => root.render(
    <Activity mode={mode}><ActiveChat id={ID} root={undefined} divisions={[]} changes={changes} onOpenChanges={() => {}} /></Activity>,
  ));
  const text = () => box.textContent ?? "";

  test("keeps the rows with a strip when the read fails, never a skeleton or an error page", async () => {
    server.ring = [3];
    chat("visible");
    await settle();
    expect(text()).toContain("turn 3");
    chat("hidden");
    await settle();
    server.down = true;
    chat("visible");
    await settle();
    expect(text()).toContain("turn 3");
    expect(text()).toContain("Could not read what is new:");
    server.down = false;
    flushSync(() => press(box, "Try again"));
    await settle();
    expect(text()).toContain("turn 3");
    expect(text()).not.toContain("Could not read what is new:");
  });

  test("keeps Stop for a second, then drops it and says Catching up until the chat is read", async () => {
    server.ring = [3];
    chat("visible");
    await settle();
    const stop = () => markupOf(box).includes('aria-label="Stop"');
    expect(stop()).toBe(true);
    chat("hidden");
    await settle();
    let release = () => {};
    server.gate = new Promise<void>((done) => { release = done; });
    chat("visible");
    await settle();
    expect(stop()).toBe(true);
    expect(text()).not.toContain("Catching up…");
    await Bun.sleep(1100);
    expect(stop()).toBe(false);
    expect(text()).toContain("Catching up…");
    release();
    server.gate = null;
    await settle();
    expect(text()).not.toContain("Catching up…");
    expect(stop()).toBe(true);
  });
});
