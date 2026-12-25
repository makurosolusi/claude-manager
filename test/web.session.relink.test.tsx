// A chat's page after the service stopped and started: what the old link said about helpers must not stay.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useManagerSession, type SessionData } from "../src/web/components/manager.session.state.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const ID = "m1";
const worker = (status: string) => ({ taskId: "t1", type: "coder", name: "coder", status, startedAt: "2026-12-23T00:00:00.000Z" });
let helpers = "running";
let socket: { onopen: ((ev: unknown) => void) | null; onmessage: ((ev: { data: string }) => void) | null; onclose: unknown; readyState: number; send: () => void; close: () => void };
const frame = (f: object) => socket.onmessage!({ data: JSON.stringify(f) });

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, "location") };
let restore = () => {};
beforeAll(() => {
  closeManagersSocket(); // a static render in an earlier file leaves the shared socket behind, never using this fake
  restore = installTinyDom();
  globalThis.fetch = (async (url: string) => Response.json(String(url) === "/api/session"
    ? { token: "t", readOnly: false }
    : { manager: { id: ID, pid: 7 }, health: [], approvals: [], events: [], workers: [worker(helpers)] })) as unknown as typeof fetch;
  globalThis.WebSocket = class { onopen = null; onmessage = null; onclose = null; readyState = 1; send() {} close() {} constructor() { socket = this; } } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "location", { value: { protocol: "http:", host: "localhost" }, configurable: true });
});
afterAll(async () => {
  closeManagersSocket();
  await Bun.sleep(10);
  resetSession();
  globalThis.fetch = real.fetch;
  globalThis.WebSocket = real.WebSocket;
  if (real.location) Object.defineProperty(globalThis, "location", real.location);
  else delete (globalThis as { location?: unknown }).location;
  restore();
});

test("a snapshot on a new link reads the helpers again", async () => {
  let session: SessionData | null = null;
  const Page = () => { session = useManagerSession(ID); return null; };
  const root = createRoot(tinyBox());
  flushSync(() => root.render(createElement(Page)));
  await Bun.sleep(20);
  frame({ type: "ready" });
  frame({ type: "snapshot", managerId: ID, events: [] });
  await Bun.sleep(20);
  expect(session!.view.workerViews?.map((w) => w.status)).toEqual(["running"]);
  helpers = "stopped"; // the host started again and no helper runs
  frame({ type: "snapshot", managerId: ID, events: [] });
  await Bun.sleep(20);
  expect(session!.view.workerViews?.map((w) => w.status)).toEqual(["stopped"]);
  flushSync(() => root.unmount());
});
