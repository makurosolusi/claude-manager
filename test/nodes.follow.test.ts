import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { follow, type FollowIo } from "../src/nodes/nodes.follow.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { centralAbove, handOver, overdueNews, setCentral } from "../src/nodes/nodes.news.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { BATCH_MAX, HEARTBEAT_MS, POLL_MS, TOOK_MAX, type RoleRecord } from "../src/nodes/nodes.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
beforeEach(() => { db = openNodesDb(); });
const role: RoleRecord = { role: "node", nodeName: "n", protocol: 1, principals: [{ id: "p1", name: "P", addedAt: 0 }] };
const add = (title: string) => appendReport(db, { kind: "progress", title, milestone: true });

/** A fake clock whose sleep advances time, and a stdin the test feeds and closes. */
function rig(onSleep?: (tick: number) => void) {
  let t = 1_000_000;
  let tick = 0;
  const lines: string[] = [];
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const stdin: AsyncIterable<string> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length) yield queue.shift()!;
        else if (closed) return;
        else await new Promise<void>((r) => (wake = r));
      }
    },
  };
  const io: FollowIo = {
    write: (l) => void lines.push(l),
    stdin,
    now: () => t,
    sleep: async (ms) => { t += ms; onSleep?.(++tick); await new Promise((r) => setTimeout(r, 0)); },
  };
  return { io, lines, envs: () => lines.map((l) => JSON.parse(l)), send: (l: string) => { queue.push(l); wake?.(); }, close: () => { closed = true; wake?.(); }, time: () => t };
}

test("catches up in batches, then streams new items and heartbeats when quiet", async () => {
  for (let i = 0; i < BATCH_MAX + 5; i++) add(`r${i}`);
  const r = rig((tick) => {
    if (tick === 1) add("live");
    if (tick === Math.ceil(HEARTBEAT_MS / POLL_MS) + 3) r.close();
  });
  await follow(db, { since: 0, role }, r.io);
  const envs = r.envs();
  expect(envs[0].items).toHaveLength(BATCH_MAX);
  expect(envs[1].items).toHaveLength(5);
  const live = envs.filter((e) => e.items.some((i: { title: string }) => i.title === "live"));
  expect(live).toHaveLength(1);
  const beats = envs.filter((e) => e.items.length === 0);
  expect(beats.length).toBeGreaterThanOrEqual(1);
  expect(envs.every((e) => e.protocol === 1 && typeof e.instanceId === "string")).toBe(true);
});

test("a foreign instance resets to 0 on the first line", async () => {
  add("a");
  const r = rig();
  r.close();
  await follow(db, { since: 5, instance: "other", role }, r.io);
  expect(r.envs()[0].reset).toBe(true);
  expect(r.envs()[0].items).toHaveLength(1);
});

test("stdin acks are recorded for a listed principal; lastSeenAt refreshes at most once per 60 s", async () => {
  const a = add("a");
  const b = add("b");
  const r = rig();
  const done = follow(db, { since: 0, principalId: "p1", role }, r.io);
  r.send(`{"ack":${a.rowid}}`);
  await Bun.sleep(5);
  const row = () => db.query<{ ackedRowid: number; lastSeenAt: number }, []>("SELECT * FROM followers WHERE principalId = 'p1'").get()!;
  expect(row().ackedRowid).toBe(a.rowid);
  const seen = row().lastSeenAt;
  r.send("not json");
  r.send(`{"ack":${b.rowid}}`);
  r.close();
  await done;
  expect(row().ackedRowid).toBe(b.rowid);
  expect(row().lastSeenAt).toBe(seen); // fake clock moved < 60 s: no refresh
});

test("a principal missing from role.json is ignored", async () => {
  const a = add("a");
  const r = rig();
  const done = follow(db, { since: 0, principalId: "stranger", role }, r.io);
  r.send(`{"ack":${a.rowid}}`);
  r.close();
  await done;
  expect(db.query("SELECT COUNT(*) AS n FROM followers").get()).toEqual({ n: 0 });
});

test("exits cleanly on stdin EOF and on EPIPE", async () => {
  add("a");
  const r = rig();
  r.close();
  await follow(db, { since: 0, role }, r.io);
  expect(r.lines.length).toBeGreaterThanOrEqual(1);

  const broken = rig();
  broken.io.write = () => { throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" }); };
  await follow(db, { since: 0, role }, broken.io);
});

/** One follow stream that gets `send` as stdin lines, then ends. */
async function session(send: string[], o: { since?: number; instance?: string; principalId?: string; role?: RoleRecord } = {}) {
  const r = rig();
  const done = follow(db, { since: 0, principalId: "p1", role, ...o }, r.io);
  for (const l of send) r.send(l);
  await Bun.sleep(5);
  r.close();
  await done;
}
const news = (text: string) => handOver(db, { text });
const tg = () => db.query<{ tg: string | null }, []>("SELECT tg FROM outbox ORDER BY rowid").all().map((r) => r.tg);
const central = () => db.query<{ central: number | null }, []>("SELECT central FROM followers WHERE principalId = 'p1'").get()?.central ?? null;

/** p1 listed and speaking, so `news` is handed to it. */
function speaking() {
  joinRole("n", { id: "p1", name: "P" }); // handOver and centralAbove read role.json
  setCentral(db, "p1", true);
}
const ids = () => db.query<{ id: string }, []>("SELECT id FROM outbox ORDER BY rowid").all().map((r) => r.id);
const took = (list: unknown[]) => JSON.stringify({ took: list });

test("an ack takes no news, a took line does, also on a later stream; false takes central back", async () => {
  speaking();
  news("a");
  news("b");
  await session(['{"central":true}', '{"ack":2}']);
  expect(centralAbove(db)).toBe(true);
  expect(tg()).toEqual(["central", "central"]);
  await session([took([ids()[0]])], { since: 2 });
  expect(tg()).toEqual(["taken", "central"]);
  await session(['{"central":false}']);
  expect(centralAbove(db)).toBe(false);
});

test("central null keeps the stored word", async () => {
  await session(['{"central":null}']);
  expect(central()).toBeNull();
  await session(['{"central":true}']);
  await session(['{"central":null}', '{"ack":1}']);
  expect(central()).toBe(1);
});

test("a row acked but not filed stays the node's to send, also when Central is back within 2 h", async () => {
  speaking();
  news("a");
  await session(['{"central":true}']);
  await session(['{"central":false}', '{"ack":1}'], { since: 1 });
  await session(['{"central":true}', '{"ack":1}'], { since: 1 });
  expect(tg()).toEqual(["central"]);
  expect(overdueNews(db, Date.now() + 2 * 3_600_000, 2 * 3_600_000).map((i) => i.title)).toEqual(["a"]);
});

test("took from another principal, an unlisted one or as garbage changes nothing and the stream goes on", async () => {
  speaking();
  news("a");
  const two = { ...role, principals: [...role.principals, { id: "p2", name: "Q", addedAt: 0 }] };
  await session([took(ids())], { principalId: "p2", role: two });
  await session([took(ids())], { principalId: "stranger" });
  await session([took([1, null, {}]), took(Array(TOOK_MAX + 1).fill("x")), '{"took":"a"}', '{"took":null}', '{"ack":1}']);
  expect(tg()).toEqual(["central"]);
  expect(db.query("SELECT ackedRowid FROM followers WHERE principalId = 'p1'").get()).toEqual({ ackedRowid: 1 });
});

test("an ack without a central line takes no news and turns central off", async () => {
  news("a");
  await session(['{"central":true}']);
  await session(['{"ack":1}']);
  expect(central()).toBe(0);
  expect(tg()).toEqual(["central"]);
});

test("an unlisted sender and malformed lines change nothing", async () => {
  news("a");
  await session(['{"central":true}', '{"ack":1}'], { principalId: "stranger", since: 1 });
  await session(['{"central":"yes"}', '{"central":1}', "null", "[]", "nonsense", '{"other":true}']);
  expect(central()).toBeNull();
  expect(tg()).toEqual(["central"]);
});
