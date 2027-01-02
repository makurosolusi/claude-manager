import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { BADGES_LINE_MAX_BYTES, follow, type FollowIo } from "../src/nodes/nodes.follow.ts";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { centralAbove, handOver, overdueNews, setCentral } from "../src/nodes/nodes.news.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { BATCH_MAX, HEARTBEAT_MS, LINE_MAX_BYTES, POLL_MS, TOOK_MAX, type RoleRecord } from "../src/nodes/nodes.types.ts";
import type { LinkFrame, OpenLink } from "../src/messages/messages.apps.ts";
import { EARS_PART_CHARS } from "../src/voice/voice.ears.types.ts";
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

/** A hub that records what the follow end does with it. */
function hub() {
  const h = { who: [] as string[], heard: [] as unknown[], closed: 0, tell: (_f: LinkFrame) => {} };
  const link: OpenLink = (who, tell) => {
    h.who.push(who);
    h.tell = tell;
    return { hear: (f) => void h.heard.push(f), close: () => void h.closed++ };
  };
  return { h, link };
}
const framed = (lines: string[]) => lines.map((l) => JSON.parse(l)).filter((e) => "watch" in e || "badges" in e);
const apps = [{ id: "a", name: "A", badge: "3" }];

test("a told frame goes out in one empty envelope at once, newest values only", async () => {
  const { h, link } = hub();
  let toldAt = 0;
  const r = rig((tick) => {
    if (tick === 1) { toldAt = r.time(); h.tell({ watch: true }); h.tell({ watch: false }); h.tell({}); }
    if (tick === 4) r.close();
  });
  let sentAt = 0;
  const write = r.io.write;
  r.io.write = (l) => { if (l.includes('"watch"')) sentAt = r.time(); write(l); };
  await follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  expect(framed(r.lines)).toEqual([expect.objectContaining({ items: [], watch: false })]);
  expect(sentAt - toldAt).toBeLessThanOrEqual(POLL_MS);
  expect(h.who).toEqual(["p1"]);
  expect(h.closed).toBe(1);
});

test("a frame told while the loop naps wakes it", async () => {
  const { h, link } = hub();
  const r = rig();
  r.io.sleep = () => new Promise<void>(() => {});
  const done = follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  await Bun.sleep(5);
  h.tell({ watch: true });
  await Bun.sleep(5);
  expect(framed(r.lines)).toHaveLength(1);
  r.close();
  await done;
});

test("badges ride with waiting items; every row and the badges arrive once", async () => {
  for (let i = 0; i < 5; i++) add(`r${i}`);
  const { link } = hub();
  const r = rig((tick) => { if (tick === 3) r.close(); });
  await follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link: (who, tell) => { const p = link(who, tell); tell({ badges: apps }); return p; } });
  expect(r.envs().flatMap((e) => e.items.map((i: { title: string }) => i.title))).toEqual(["r0", "r1", "r2", "r3", "r4"]);
  expect(framed(r.lines)).toHaveLength(1);
  expect(r.envs()[0].badges).toEqual(apps);
});

test("a frame that would push an envelope over the line limit follows the items", async () => {
  add("big");
  const { link } = hub();
  const huge = [{ id: "a", name: "x".repeat(LINE_MAX_BYTES - 200), badge: null }];
  const r = rig((tick) => { if (tick === 2) r.close(); });
  await follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link: (who, tell) => { const p = link(who, tell); tell({ badges: huge }); return p; } });
  expect(r.lines.every((l) => Buffer.byteLength(l) <= LINE_MAX_BYTES + 1)).toBe(true);
  expect(r.envs()[0].items).toHaveLength(1);
  expect(r.envs()[0].badges).toBeUndefined();
  expect(r.envs()[1]).toMatchObject({ items: [], badges: huge });
});

test("stdin frames reach the hub beside ack; an oversize badges line loses the badges only", async () => {
  const a = add("a");
  const { h, link } = hub();
  const r = rig();
  const done = follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  r.send(JSON.stringify({ badges: apps }));
  r.send(`{"ack":${a.rowid},"watch":true}`);
  r.send(JSON.stringify({ badges: ["x".repeat(BADGES_LINE_MAX_BYTES)] }));
  r.send('{"watch":"yes","badges":{}}');
  r.send("{broken");
  r.send(JSON.stringify({ badges: ["x".repeat(BADGES_LINE_MAX_BYTES)], watch: false }));
  r.send('{"other":1}');
  await Bun.sleep(5);
  r.close();
  await done;
  expect(h.heard).toEqual([
    { badges: apps, watch: undefined }, { watch: true, badges: undefined }, { watch: "yes", badges: {} }, { watch: false, badges: undefined },
  ]);
  expect(db.query("SELECT ackedRowid FROM followers WHERE principalId = 'p1'").get()).toEqual({ ackedRowid: a.rowid });
});

test("a badges line with a full list of icons reaches the hub", async () => {
  const { h, link } = hub();
  const r = rig();
  const done = follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  const full = ["x".repeat(150_000)];
  r.send(JSON.stringify({ badges: full }));
  await Bun.sleep(5);
  r.close();
  await done;
  expect(h.heard).toEqual([{ badges: full, watch: undefined }]);
});

test("a clip of 40 s in parts: whole and in order, one part to a line, the reports and the numbers between them", async () => {
  const { h, link } = hub();
  const data = "A".repeat(EARS_PART_CHARS);
  const clip = Array.from({ length: 8 }, (_, part) => ({ clip: "c1", part, of: 8, data }));
  const r = rig((tick) => {
    if (tick === 1) { add("before"); for (const ears of clip) h.tell({ ears }); h.tell({ ears: { play: "c1" } }); h.tell({ badges: apps }); add("after"); }
    if (tick === 4) r.close();
  });
  await follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  expect(r.envs().flatMap((e) => (e.ears ? [e.ears] : []))).toEqual([...clip, { play: "c1" }]);
  expect(r.lines.every((l) => Buffer.byteLength(l) <= LINE_MAX_BYTES + 1)).toBe(true);
  const first = r.envs().findIndex((e) => e.ears);
  const at = (is: (e: { items: { title: string }[]; badges?: unknown }) => unknown) => r.envs().findIndex(is) - first;
  expect([at((e) => e.items.some((i) => i.title === "after")), at((e) => e.badges)]).toEqual([0, 0]); // nothing waits for the sound
});

test("a stop goes ahead of the parts that still wait, and ears lines on stdin reach the hub", async () => {
  const { h, link } = hub();
  const r = rig((tick) => {
    if (tick === 1) for (const ears of [{ ask: true }, { clip: "c1", part: 0, of: 1, data: "AAAA" }, { play: "c1" }, { stop: true }] as const) h.tell({ ears });
    if (tick === 4) r.close();
  });
  r.send('{"ears":{"screens":["100.64.0.8"]}}');
  await follow(db, { since: 0, principalId: "p1", role }, { ...r.io, link });
  expect(r.envs().flatMap((e) => (e.ears ? [e.ears] : []))).toEqual([{ ask: true }, { stop: true }]);
  expect(h.heard).toEqual([{ watch: undefined, badges: undefined, ears: { screens: ["100.64.0.8"] } }]);
});

test("no link for an unlisted principal; a throwing hub leaves the reports alone", async () => {
  const a = add("a");
  const { h, link } = hub();
  const r = rig();
  r.close();
  await follow(db, { since: 0, principalId: "stranger", role }, { ...r.io, link });
  expect(h.who).toEqual([]);

  const boom = () => { throw new Error("boom"); };
  for (const broken of [boom as OpenLink, (() => ({ hear: boom, close: boom })) as OpenLink]) {
    const s = rig();
    const done = follow(db, { since: 0, principalId: "p1", role }, { ...s.io, link: broken });
    s.send(`{"ack":${a.rowid},"watch":true}`);
    await Bun.sleep(5);
    s.close();
    await done;
    expect(s.envs()[0].items).toHaveLength(1);
  }
});

test("an unlisted sender and malformed lines change nothing", async () => {
  news("a");
  await session(['{"central":true}', '{"ack":1}'], { principalId: "stranger", since: 1 });
  await session(['{"central":"yes"}', '{"central":1}', "null", "[]", "nonsense", '{"other":true}']);
  expect(central()).toBeNull();
  expect(tg()).toEqual(["central"]);
});
