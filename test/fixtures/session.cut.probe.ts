// test-only: useManagerSession (mini.react.ts) over a socket whose host stops in the middle of a turn and comes back; prints the turn and the
// recorded pid at each step.
import { mock } from "bun:test";
import { render } from "./mini.react.ts";

const ID = "m1";
const EVENTS = [{ type: "user", uuid: "u1", text: "halo" }, { type: "message", msgId: "a1", text: "Saya mulai.", toolUses: [{ id: "t1", name: "Read", input: {} }] }];
const listeners = new Map<string, (f: unknown) => void>();
const socket = { on: (e: string, cb: (f: unknown) => void) => { listeners.set(e, cb); return () => {}; }, subscribe() {}, unsubscribe() {} };
let host: { pid: number | null; events: unknown[] } = { pid: 42, events: EVENTS };
let reads = 0;
// The hook listens for a wake; nothing here ever sleeps, so the listeners are never called.
const deaf = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, { window: deaf, document: deaf });
mock.module("@/lib/use.managers.ts", () => ({ useManagersSocket: () => socket, refreshInbox: () => {} }));
globalThis.fetch = (async (url: string) => {
  if (String(url).includes("/api/session")) return Response.json({ token: "t" });
  if (!String(url).endsWith(`/api/managers/${ID}`)) return Response.json({ workers: [] });
  reads++;
  return Response.json({ manager: { id: ID, pid: host.pid }, health: [], approvals: [], events: host.events });
}) as unknown as typeof fetch;
const { useManagerSession } = await import("../../src/web/components/manager.session.state.tsx");

const steps: unknown[] = [];
const look = async () => {
  render(() => useManagerSession(ID));
  await Bun.sleep(20); // the reads settle
  const s = render(() => useManagerSession(ID));
  steps.push({ turn: s.view.chat.turn, pid: s.manager?.pid ?? null, reads });
};
await look();
listeners.get("snapshot")!({ managerId: ID, events: EVENTS });
await look();
host = { pid: null, events: [] }; // the new host: the chat was cut, nothing of it is in memory, and no status frame said so
listeners.get("snapshot")!({ managerId: ID, events: [] });
await look();
console.log(JSON.stringify(steps));
process.exit(0);
