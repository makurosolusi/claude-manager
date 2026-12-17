import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { follow, type FollowIo } from "../src/nodes/nodes.follow.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { BATCH_MAX, HEARTBEAT_MS, POLL_MS, type RoleRecord } from "../src/nodes/nodes.types.ts";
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
