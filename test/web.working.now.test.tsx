// T-1774: who works in a chat, and who is free, is never said before it was read: kept over a page change, unknown after a reload.
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import type { WorkerView } from "../src/host/workers.types.ts";
import { useActiveData, type ActiveData } from "../src/web/components/workspace.active.data.tsx";
import { heldEntries, resetStore } from "../src/web/lib/api.store.ts";
import { fill } from "../src/web/lib/first.draw.ts";
import { useHeroData, type HeroData } from "../src/web/lib/workspace.hero.use.ts";
import { tabData } from "../src/web/lib/view.tab.allow.ts";
import { ID, frame, installCatchUp, root, settle, snapshot } from "./web.chat.catchup.helpers.tsx";

installCatchUp();

const helper = (over: Partial<WorkerView> = {}): WorkerView =>
  ({ taskId: "t1", agentId: "ab1", toolUseId: "tu1", type: "coder", status: "running", description: "Fix the cart", startedAt: "2026-12-26T10:00:00.000Z", ...over }) as WorkerView;
const record = (pid: number | null) => ({ id: ID, pid, status: pid ? "working" : "waiting", agent: "claude", cwd: "/work", restarts: [], transcriptPath: "/t", createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" });

/** What the host and the session's own files say; a `gate` holds that answer back. */
let host: { pid: number | null; workers: WorkerView[]; gate?: Promise<void>; down?: boolean };
let files: { workers: WorkerView[]; gate?: Promise<void>; down?: boolean; asked: number };
beforeAll(() => {
  const rest = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const answer = async (from: { gate?: Promise<void>; down?: boolean }, body: () => object) => {
      await from.gate;
      return from.down ? Response.json({ error: "no answer" }, { status: 500 }) : Response.json(body());
    };
    if (pathname === `/api/managers/${ID}`) return answer(host, () => ({ manager: record(host.pid), health: [], approvals: [], events: [{ type: "user", uuid: "u1", text: "turn 1" }], workers: host.workers }));
    if (pathname === `/api/managers/${ID}/terminal/workers`) { files.asked++; return answer(files, () => ({ workers: files.workers })); }
    if (pathname === `/api/managers/${ID}/workers`) return answer(host, () => ({ workers: host.workers }));
    if (pathname === "/api/managers") return Response.json({ managers: [record(host.pid)], others: [], max: 5 });
    return rest(input, init);
  }) as typeof fetch;
});
beforeEach(() => {
  host = { pid: 7, workers: [helper()] };
  files = { workers: [], asked: 0 };
});
afterEach(() => fill([]));

const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
let data: ActiveData;
/** The helpers at every draw: a wrong word for one draw is seen too. */
let drawn: (string[] | null)[] = [];
function Page() {
  data = useActiveData({ id: ID, root: undefined, changes, onOpenChanges: () => {}, filesRev: "" });
  drawn.push(data.s.view.workerViews?.map((w) => `${w.type} ${w.status}`) ?? null);
  return null;
}
const open = () => { drawn = []; flushSync(() => root.render(<Page />)); };
const leave = () => flushSync(() => root.render(null));
const WORKS = ["coder running"];
const gate = () => Promise.withResolvers<void>();

/** The page as a reload leaves it: only what the tab copy may hold is still there. */
function reload(): void {
  const kept = heldEntries().map(({ entry }) => ({ ...entry, data: tabData(entry.path, entry.data) })).filter((e) => e.data !== undefined);
  resetStore();
  const list = { managers: [{ ...record(7), pid: null, transcriptPath: null, status: "waiting" }], others: [], max: 5 };
  fill([...kept.filter((e) => e.path !== "/api/managers"), { url: "/api/managers", path: "/api/managers", data: list, okAt: Date.now() }]);
}

test("a page change keeps who works until the fresh read is in, then takes what that says", async () => {
  open();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
  leave();
  const read = gate();
  host = { pid: 7, workers: [], gate: read.promise };
  open();
  await settle();
  expect(drawn.filter((d) => d === null || d.length === 0)).toEqual([]);
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual([]);
});

test("a read that failed says nothing about who works, rather than what was so before", async () => {
  open();
  await settle();
  leave();
  host = { ...host, down: true };
  open();
  await settle();
  expect(drawn.at(-1)).toBeNull();
});

test("after a reload nobody is named working or free until the read", async () => {
  open();
  await settle();
  leave();
  reload();
  const read = gate();
  host.gate = read.promise;
  open();
  await settle();
  expect(new Set(drawn)).toEqual(new Set([null]));
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
});

test("a snapshot that comes before the read does not make a running chat look like one without a host", async () => {
  open();
  await settle();
  leave();
  reload();
  const read = gate();
  host.gate = read.promise;
  open();
  await settle();
  frame({ type: "ready" });
  snapshot();
  await settle();
  expect(files.asked).toBe(0);
  expect(drawn.at(-1)).toBeNull();
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
});

test("a chat a terminal runs is unknown until its own files were read, and stays so when they cannot be", async () => {
  const read = gate();
  host = { pid: null, workers: [] };
  files = { workers: [helper()], gate: read.promise, asked: 0 };
  open();
  await settle();
  expect(files.asked).toBe(1);
  expect(drawn.at(-1)).toBeNull();
  read.resolve();
  await settle();
  expect(drawn.at(-1)).toEqual(WORKS);
  // None in the files is an answer too.
  leave();
  files = { workers: [], asked: 0 };
  open();
  await settle();
  expect(drawn).toContainEqual(WORKS);
  expect(drawn.at(-1)).toEqual([]);
  leave();
  resetStore();
  files = { workers: [], down: true, asked: 0 };
  open();
  await settle();
  expect(drawn.at(-1)).toBeNull();
});

test("the new-chat box keeps who is busy over a page change, and not over a reload", async () => {
  let hero: HeroData;
  const Hero = () => { hero = useHeroData(); return null; };
  flushSync(() => root.render(<Hero />));
  await settle();
  expect([...hero!.busy].sort()).toEqual(["claude", "coder"]);
  leave();
  host.gate = gate().promise;
  flushSync(() => root.render(<Hero />));
  expect([...hero!.busy].sort()).toEqual(["claude", "coder"]);
  leave();
  reload();
  flushSync(() => root.render(<Hero />));
  expect([...hero!.busy]).toEqual([]);
});
