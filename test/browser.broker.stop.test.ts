import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimSession, readSession, readSessions, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import { readSeen } from "../src/browser/browser.seen.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { RowsResult } from "../src/machine/process.scan.ts";
import { createBroker, type Broker, type BrokerOptions } from "../src/server/browser.broker.ts";
import type { TermWs } from "../src/server/managers.term.ts";
import type { ServerFrame } from "../src/server/managers.types.ts";
import { dashboardsDir } from "../src/server/dashboard.registry.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { until } from "./managers.term.fixture.ts";

// A stopped broker does nothing any more, and a second dashboard on the same home leaves the first one's state alone.

let rig: Rig;
let site: PageServer;
let brokers: Broker[];
let frames: ServerFrame[];
/** Sessions whose CDP address was asked for: a watcher was started on them. */
let watched: string[];

beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
  [brokers, frames, watched] = [[], [], []];
});
afterEach(async () => {
  for (const b of brokers) b.stop();
  await Promise.all(brokers.map((b) => b.settled())); // their `stream disable` calls, before the fake goes
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const HAND_BACK = 20;
const ws = { data: { by: "loopback", hello: true }, send: () => 1, getBufferedAmount: () => 0 } as unknown as TermWs;

function broker(o: BrokerOptions = {}): Broker {
  const b = createBroker((_ws, f) => void frames.push(f), false, [ws], {
    deps: () => rig.deps, scanMs: SLOW, reapMs: SLOW, handBackMs: HAND_BACK, seen: false, chime: false, permissions: false,
    terminalInput: () => "loopback",
    owner: { cdpUrlOf: async (_run, id) => (watched.push(id), Promise.reject(new Error("no browser"))) },
    watchRetryMs: SLOW, ...o,
  });
  brokers.push(b);
  return b;
}

/** A session the owner took over from a dashboard. */
function held(over: Partial<StoredSession> = {}): string {
  return claimSession("abcdef123456", (id) => ({
    id, owner: { callerId: "abcdef123456", agent: "coder", task: "" }, profile: "work", clone: null, streamPort: null, daemonPid: null,
    createdAt: 1, lastBeat: 1, lastAction: "click", url: "meet.example.com/", control: "owner", controlBy: "dashboard:loopback", ownerSince: 1, attention: null, headed: false, ...over,
  })).id;
}

/** Another dashboard running on this home (the parent process stands in for it). */
function otherDashboard() {
  mkdirSync(dashboardsDir(), { recursive: true });
  writeFileSync(join(dashboardsDir(), `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, port: 4568, startedAt: new Date().toISOString(), version: "0", agentSession: null }));
}

test("a process scan still in flight at stop writes nothing, hands nothing back and starts no watcher", async () => {
  const rows = Promise.withResolvers<RowsResult>();
  const b = broker({ seen: { listRows: () => rows.promise, startOf: () => null, scanMs: SLOW } });
  const id = held();
  b.stop();
  rows.resolve({ supported: true, rows: [{ pid: 11, ppid: 1, uid: 501, ageSec: 5, rssKb: 1, cpu: 0, stat: "S", tty: "??", command: "chromium --remote-debugging-port=9222" }] });
  await Bun.sleep(HAND_BACK * 5);
  expect(readSession(id)?.control).toBe("owner");
  expect(watched).toEqual([]);
  expect(readSeen()).toEqual([]);
});

test("a socket that closes, a list push and a frame after stop do nothing", async () => {
  const b = broker();
  const id = held();
  b.stop();
  b.leaveAll(ws);
  b.push();
  b.handle(ws, { type: "bsub", id, mode: "stage" });
  await Bun.sleep(HAND_BACK * 5);
  expect(readSession(id)?.control).toBe("owner");
  expect(watched).toEqual([]);
  expect(frames).toEqual([]);
  expect(b.stats()).toEqual([]);
});

test("the page's address still waiting to be saved at stop is not written", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check" }, caller("abcdef123456"), rig.deps);
  const b = broker();
  b.handle(ws, { type: "bsub", id: s.id, mode: "stage" });
  await until(() => frames.some((f) => f.type === "bstate" && f.stream === "live"));
  const before = readSession(s.id)!.url;
  await rig.deps.run(["--session", s.id, "open", `${site.url}/moved`]);
  await until(() => frames.some((f) => f.type === "bstate" && f.url.endsWith("/moved")));
  b.stop();
  await Bun.sleep(450); // past PAGE_SAVE_MS
  expect(readSession(s.id)?.url).toBe(before);
});

test("after stop the one call left is the stream disable, and settled() waits for it", async () => {
  const s = await openSession({ url: `${site.url}/account`, profile: "admin", task: "check" }, caller("abcdef123456"), rig.deps);
  const gate = Promise.withResolvers<void>();
  const run = rig.deps.run;
  const after: string[] = [];
  let stopped = false;
  rig.deps.run = async (argv, stdin) => {
    if (stopped) after.push(argv.slice(2).join(" "));
    if (argv.includes("disable")) await gate.promise;
    return run(argv, stdin);
  };
  const b = broker();
  b.handle(ws, { type: "bsub", id: s.id, mode: "stage" });
  await until(() => frames.some((f) => f.type === "bstate" && f.stream === "live"));
  stopped = true;
  b.stop();
  let done = false;
  const settled = b.settled().then(() => (done = true));
  await Bun.sleep(100);
  expect(done).toBe(false);
  gate.resolve();
  await settled;
  expect(after).toEqual(["stream disable"]);
});

test("settled() also waits for each watcher's `get cdp-url` that stop() found running, and nothing connects late", async () => {
  const gates: PromiseWithResolvers<string>[] = [];
  const cdpUrlOf = () => (gates.push(Promise.withResolvers<string>()), gates.at(-1)!.promise);
  const connected: string[] = [];
  const b = broker({
    owner: { cdpUrlOf, watchCdp: () => (connected.push("owner"), { close: () => {} }) },
    permissions: { cdpUrlOf, link: async () => (connected.push("permissions"), Promise.reject(new Error("no browser"))) },
  });
  held();
  b.push(); // the owner holds it: both watchers ask for the address
  expect(gates.length).toBe(2);
  b.stop();
  let done = false;
  const settled = b.settled().then(() => (done = true));
  gates[0]!.reject(new Error("no browser"));
  await Bun.sleep(20);
  expect(done).toBe(false); // the other call still runs
  gates[1]!.resolve("ws://127.0.0.1:1/x");
  await settled;
  expect(connected).toEqual([]);
});

test("a second dashboard on the same home does not hand back what the owner holds in the first", async () => {
  otherDashboard();
  const id = held();
  broker().push();
  await Bun.sleep(HAND_BACK * 5);
  expect(readSession(id)?.control).toBe("owner");
});

test("with another dashboard running, the one the owner used still hands back after their last tab", async () => {
  otherDashboard();
  const id = held({ control: "agent", controlBy: null, ownerSince: null });
  const b = broker();
  b.handle(ws, { type: "bcontrol", id, take: true });
  await until(() => readSession(id)?.control === "owner");
  b.leaveAll(ws);
  await until(() => readSession(id)?.control === "agent");
  // Taken again elsewhere: that hold is not this dashboard's.
  b.push();
  updateSession(id, (r) => Object.assign(r, { control: "owner", controlBy: "dashboard:loopback" }));
  b.push();
  await Bun.sleep(HAND_BACK * 5);
  expect(readSession(id)?.control).toBe("owner");
});

test("a second dashboard on the same home leaves the first one's open question; alone, a left one is cleared", async () => {
  const link = async () => ({ set: async () => {}, hosts: async () => [], listen: () => {}, close: () => {} });
  const permissions = { link, cdpUrlOf: async () => "ws://127.0.0.1:1/x", notify: async () => {} };
  const ask = { id: "q-p1", origin: "https://meet.example.com", wants: ["camera" as const], at: 1, computer: "studio" };
  const id = held({ control: "agent", controlBy: null, ask });
  otherDashboard();
  broker({ permissions }).push();
  expect(readSessions()[0]?.ask).toEqual(ask);
  writeFileSync(join(dashboardsDir(), `${process.ppid}.json`), "{}"); // gone
  broker({ permissions }).push();
  expect(readSession(id)?.ask).toBeNull();
});
