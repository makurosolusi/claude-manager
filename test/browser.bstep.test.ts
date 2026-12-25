import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendLedger, type LedgerRow } from "../src/browser/browser.ledger.ts";
import { openSession } from "../src/browser/browser.session.ts";
import { browserModule } from "../src/server/browser.api.ts";
import { createControlHub } from "../src/server/browser.control.hub.ts";
import { BSTEP_MAX_ROWS } from "../src/server/browser.steps.ts";
import type { TermWs } from "../src/server/managers.term.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// bstep: new ledger rows of a session go once a second (batched) to the sockets watching it, and only to them; too many
// rows or a batch a backed-up socket could not take become a reset; the pushed session list carries chat and signals.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn(); // the hub's own waits for its `stream disable` calls
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const hub = () => start({ hub: { browser: { deps: () => rig.deps, scanMs: 40, reapMs: SLOW } } });
const open = (id = "abcdef123456") => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(id), rig.deps);
type Frame = Record<string, unknown>;
const steps = (frames: Frame[]) => frames.filter((f) => f.type === "bstep");
const T0 = 1_700_000_000_000; // test-only
const put = (session: string, i: number, over: Partial<LedgerRow> = {}) =>
  appendLedger({ ts: T0 + i, session, agent: "a", profile: "admin", target: "x.test/p", verb: "click", decision: "allow", result: "ok", ...over });

test("a viewer gets the new rows in order with their positions; a socket that does not watch gets none", async () => {
  const s = await open();
  const port = hub();
  const [watcher, other] = [await client(port), await client(port)];
  watcher.send({ type: "bsub", id: s.id, mode: "thumb" });
  await watcher.wait("bevent");
  await other.wait("bevent");
  await Bun.sleep(120); // the first scan has seen the (empty) ledger
  for (let i = 0; i < 3; i++) put(s.id, i);
  await until(() => steps(watcher.frames).flatMap((f) => f.rows as unknown[]).length === 3);
  const rows = steps(watcher.frames).flatMap((f) => f.rows as { n: number; verb: string }[]);
  expect(rows.map((r) => r.n)).toEqual([1, 2, 3]); // row 0 is the `open` row openSession wrote
  expect(steps(watcher.frames)[0]).toMatchObject({ id: s.id, from: 1 });
  expect(steps(other.frames)).toEqual([]);
});

test("more new rows than one frame holds are not sent: a reset with the new position", async () => {
  const s = await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bevent");
  await Bun.sleep(120);
  const count = BSTEP_MAX_ROWS + 1;
  for (let i = 0; i < count; i++) put(s.id, i);
  await until(() => steps(c.frames).length > 0);
  const total = steps(c.frames).reduce((n, f) => n + (f.rows as unknown[]).length, 0);
  expect(steps(c.frames).some((f) => f.reset === true && (f.rows as unknown[]).length === 0 && f.from === count + 1)).toBe(true); // after the `open` row and the new ones
  expect(total).toBe(0);
});

test("a batch a backed-up socket could not take makes the next one a reset", async () => {
  const s = await open();
  const sent: Frame[] = [];
  let buffered = 0;
  const ws = { data: { hello: true }, readyState: 1, getBufferedAmount: () => buffered, send: (j: string) => sent.push(JSON.parse(j)) } as unknown as TermWs;
  const h = createControlHub(() => undefined, [ws], {
    deps: () => rig.deps, readOnly: true, terminalInput: () => "owner" as never, scanMs: SLOW, reapMs: SLOW,
    feeds: () => [], viewersOf: () => [ws], gone: () => undefined, present: () => false,
  });
  try {
    h.scan(); // the first sight of the ledger
    put(s.id, 0);
    buffered = 10 * 1024 * 1024;
    h.scan();
    expect(sent).toEqual([]); // dropped, not sent
    buffered = 0;
    put(s.id, 1);
    h.scan();
    expect(sent).toEqual([{ type: "bstep", id: s.id, from: 3, rows: [], reset: true }]); // the open row, the dropped one and this one
    put(s.id, 2);
    h.scan();
    expect(sent.at(-1)).toMatchObject({ from: 3, rows: [{ n: 3 }] }); // the page reloaded; rows flow again
  } finally {
    h.stop();
  }
});

test("the pushed list names the chat and carries the signals; the plain GET does not", async () => {
  const s = await open("abcdef123456");
  put(s.id, 0, { net: 2, pageErr: 1, change: "full" });
  const port = hub();
  const c = await client(port);
  await until(() => c.frames.some((f) => f.type === "bevent"));
  const view = (c.frames.filter((f) => f.type === "bevent").at(-1)!.sessions as Frame[]).find((v) => v.id === s.id)!;
  expect(view.chat).toBe("abcdef123456");
  expect(view.signals).toMatchObject({ steps: 2, net: 2, pageErr: 1, lastStepAt: T0 });
  expect(view.anomalies).toEqual(["errors", "network", "idle"]); // the last step is from 2023: long idle
  expect(view.owner).toEqual({ callerId: null, agent: "agent", task: "t" });
  const res = await browserModule.read(undefined as never, new URL("http://127.0.0.1:1/api/browser/sessions"));
  const plain = ((await res!.json()) as { sessions: Frame[] }).sessions[0]!;
  expect([plain.chat, plain.signals, plain.anomalies]).toEqual([null, null, []]);
});
