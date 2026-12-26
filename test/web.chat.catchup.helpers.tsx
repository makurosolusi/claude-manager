// The harness of the catch-up tests: a fake host and socket, and one chat page inside <Activity>.
import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import { Activity } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useSessionActions } from "../src/web/components/manager.session.actions.tsx";
import { useCatchUp } from "../src/web/components/manager.session.catchup.tsx";
import { olderThanLive } from "../src/web/components/manager.session.model.tsx";
import { useManagerSession, type SessionData } from "../src/web/components/manager.session.state.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

export const ID = "m1";
type Msg = { id: string; role: "user"; text: string };
const msg = (n: number): Msg => ({ id: `u${n}`, role: "user", text: `turn ${n}` });
const ev = (n: number) => ({ type: "user", uuid: `u${n}`, text: `turn ${n}` });
export const approval = (id: string) => ({ id, managerId: ID, status: "pending", tool: "Bash", input: {}, createdAt: "2026-12-26T00:00:00.000Z" });

/** What the server holds now; a test moves it on while the chat is away. */
export let server: { turns: number; ring: number[]; approvals: object[]; asked: number; down: boolean; transcriptDown: boolean; gate: Promise<void> | null };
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

export let socket: { onmessage: ((e: { data: string }) => void) | null; onclose: ((e: { code: number }) => void) | null };
export const frame = (f: object) => socket.onmessage!({ data: JSON.stringify(f) });
export const snapshot = () => frame({ type: "snapshot", managerId: ID, events: server.ring.map(ev) });
export const lose = () => flushSync(() => socket.onclose!({ code: 1006 }));

export let root: Root;
export let box: HTMLElement;
export const settle = () => Bun.sleep(40);
export let session: SessionData;
export let act: ReturnType<typeof useSessionActions>;
export let catching: ReturnType<typeof useCatchUp>;
/** What the scroll was told to hold, and whether he reads above the end. */
export const reader = { atBottom: true, held: 0, ref: { current: null as HTMLElement | null }, hold: () => { reader.held++; } };
function Page() {
  session = useManagerSession(ID);
  act = useSessionActions(ID);
  catching = useCatchUp(session, act, reader);
  return null;
}
export const draw = (mode: "visible" | "hidden") => flushSync(() => root.render(<Activity mode={mode}><Page /></Activity>));
/** Every turn on the page, older pages first, as the chat lists them. */
export const rows = () => [...olderThanLive(act.earlier.items, session.view.chat), ...session.view.chat.messages].map((m) => m.id);
export const all = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `u${from + i}`);

export async function open(): Promise<void> {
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
export async function away(turns: number): Promise<void> {
  draw("hidden");
  await settle();
  server.turns = turns;
  server.ring = [turns];
  draw("visible");
}
export async function back(): Promise<void> {
  await settle();
  snapshot();
  await settle();
}

/** Puts the fake host, socket and DOM in place for the calling test file, and a fresh page per test. */
export function installCatchUp(): void {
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
}
