import { describe, expect, test } from "bun:test";
import { acceptDevice, blockDevice, unlinkDevice } from "../src/peers/peers.link.ts";
import { fileOnWire, fileRow, openFile, stageFile } from "../src/people/people.files.ts";
import { kickPeople, startPeople } from "../src/people/people.host.ts";
import { noteSent } from "../src/people/people.out.ts";
import { deleteMessage } from "../src/people/people.prune.ts";
import { ALL_PER_HOUR, CHUNKS_PER_HOUR, CHUNK_WINDOW, pausesOf, REST_MS } from "../src/people/people.send.ts";
import { markRead } from "../src/people/people.store.ts";
import { CHUNK_BYTES, FILE_MAX_BYTES } from "../src/people/people.types.ts";
import { chatting, linkedPair, managerRows, messages, read, ready, relay, say, seen, stateOf, talk, texts, useRelay, type Person } from "./people.flow.helpers.ts";
import type { Relay } from "./peers.link.helpers.ts";

useRelay();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const queued = (r: Relay, to: Person) => (r.server.db.query(`SELECT COUNT(*) AS n FROM peer_msg WHERE recipient = '${to.id}'`).get() as { n: number }).n;
/** The relay loses everything it holds. */
const lose = (r: Relay) => void r.server.db.query("DELETE FROM peer_msg").run();
const bytesOf = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 9)) & 255);
const attach = (p: Person, n: number, name = "SECRETNAME.bin") => stageFile(p.chat, name, bytesOf(n), p.now(), p.dir, () => 100 * 1024 ** 3).id;
const quiet = (...all: Person[]) => {
  for (const p of all) {
    expect(managerRows(p)).toBe(0);
    expect(p.log.join("\n")).not.toMatch(/SECRET/);
  }
};

describe("two devices over the relay", () => {
  test("text both ways, delivered, read, deleted for both; the managers' side never sees any of it", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    expect([ready(a, b), ready(b, a)]).toEqual(["ready", "ready"]);
    const m = say(a, b, "SECRETWORD one");
    expect(stateOf(a, b, m)).toBe("waiting");
    await a.people.round();
    expect(stateOf(a, b, m)).toBe("sent");
    await talk(a, b);
    expect(texts(b, a)).toEqual(["SECRETWORD one"]);
    expect(stateOf(a, b, m)).toBe("delivered");
    expect(b.changes.filter((c) => c.message)).toEqual([{ message: true, muted: false }]);
    markRead(b.chat, a.id, 1e9, b.now());
    say(b, a, "SECRETWORD two");
    await talk(a, b);
    expect(stateOf(a, b, m)).toBe("read");
    expect(texts(a, b)).toEqual(["SECRETWORD one", "SECRETWORD two"]);
    deleteMessage(a.chat, b.id, m, { mine: true, both: true }, a.dir);
    await talk(a, b);
    expect(messages(b, a).map((x) => x.kind)).toEqual(["deleted", "msg"]);
    quiet(a, b);
  });

  test("a friend's first hello is lost while he waits to be accepted: `ack` brings it back", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r, false);
    await b.people.round();
    expect(await read(a)).toBe(1);
    expect(a.chat.query("SELECT COUNT(*) AS n FROM hello").get()).toEqual({ n: 0 }); // nothing of him was opened
    acceptDevice(a.db, b.id);
    say(a, b, "hi");
    await talk(a, b);
    expect([ready(b, a), ready(a, b), texts(b, a).length]).toEqual(["ready", "waiting", 0]);
    b.skew = 61_000;
    await talk(a, b);
    expect(ready(a, b)).toBe("ready");
    expect(texts(b, a)).toEqual(["hi"]);
  });

  test("our hello gets lost: it is sent again once theirs says so", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r);
    await a.people.round();
    lose(r);
    await b.people.round();
    await read(a);
    a.skew = 61_000;
    await talk(a, b);
    expect([ready(a, b), ready(b, a)]).toEqual(["ready", "ready"]);
  });

  test("a lost message is sealed again after an hour, one that comes twice shows once, and reordered ones all arrive", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const m = say(a, b, "lost");
    await a.people.round();
    lose(r);
    await talk(a, b);
    expect(texts(b, a)).toEqual([]);
    a.skew = HOUR + MIN;
    seen(a, b);
    await talk(a, b);
    expect([texts(b, a), stateOf(a, b, m)]).toEqual([["lost"], "delivered"]);
    // the receipt is lost: it is sealed and sent once more, and shown once
    const again = say(a, b, "receipt lost");
    await a.people.round();
    await read(b);
    await b.people.round();
    lose(r);
    a.skew += HOUR + MIN;
    seen(a, b);
    await talk(a, b);
    expect([texts(b, a), stateOf(a, b, again)]).toEqual([["lost", "receipt lost"], "delivered"]);
    for (const t of ["one", "two", "three"]) say(a, b, t);
    await a.people.round();
    r.server.db.query("UPDATE peer_msg SET seq = 1000000 - seq").run(); // the relay turns the order around
    await talk(a, b);
    expect(messages(b, a).slice(2).map((x) => [x.text, x.late ?? false])).toEqual([["three", false], ["two", true], ["one", true]]);
  });

  test("a side that is away: text and the first 40 chunks wait at the relay, the rest follows", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, CHUNK_BYTES * 50);
    say(a, b, "for later", file);
    await a.people.round();
    expect(queued(r, b)).toBe(1 + CHUNK_WINDOW);
    expect(pausesOf(a.chat, { device: b.id, lastSeen: null }, a.now())(file)).toEqual({ why: "offline", until: null });
    const m = say(a, b, "and this too");
    await a.people.round();
    expect(stateOf(a, b, m)).toBe("sent"); // text does not wait behind the file
    await talk(a, b);
    expect(texts(b, a)).toEqual(["for later", "and this too"]);
    expect(messages(b, a)[0]!.file!.state).toBe("done");
  });

  test("10 MB with both hosts restarted in the middle, lost chunks and a lost ending", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, FILE_MAX_BYTES);
    say(a, b, "SECRETWORD", file);
    await a.people.round();
    await read(b);
    await b.people.round();
    await read(a);
    a.restart();
    b.restart();
    await a.people.round();
    r.server.db.query("DELETE FROM peer_msg WHERE seq IN (SELECT seq FROM peer_msg LIMIT 3)").run();
    await talk(a, b);
    for (const hours of [1, 2]) { // whatever is left is sent again after an hour without progress
      a.skew = b.skew = hours * (HOUR + MIN);
      seen(a, b);
      await talk(a, b);
    }
    const got = messages(b, a)[0]!.file!;
    expect(got).toMatchObject({ state: "done", moved: FILE_MAX_BYTES, name: "SECRETNAME.bin" });
    expect(Bun.hash(openFile(b.chat, got.id, b.dir).bytes)).toBe(Bun.hash(bytesOf(FILE_MAX_BYTES)));
    expect(fileRow(a.chat, file)!.state).toBe("done");
    quiet(a, b);
  }, 60_000);

  test("a file that arrives broken is removed and cancelled over there", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, CHUNK_BYTES * 2);
    a.chat.query("UPDATE files SET sha256 = ? WHERE id = ?").run("0".repeat(64), file);
    say(a, b, "", file);
    await talk(a, b);
    expect([messages(b, a)[0]!.file!.state, fileRow(a.chat, file)!.state]).toEqual(["broken", "cancelled"]);
  });
});

describe("the allowance shared with the managers", () => {
  test("chunks stop at 240 an hour, text goes on to 280, then everything waits; the page knows until when", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, CHUNK_BYTES * 3);
    a.chat.query("DELETE FROM sent").run();
    const start = a.now();
    for (let i = 0; i < CHUNKS_PER_HOUR; i++) noteSent(a.chat, "chunk", start);
    say(a, b, "text", file);
    await a.people.round();
    expect(queued(r, b)).toBe(1);
    expect(pausesOf(a.chat, { device: b.id, lastSeen: a.now() }, a.now())(file)).toEqual({ why: "hour", until: start + HOUR });
    for (let i = 0; i < ALL_PER_HOUR - CHUNKS_PER_HOUR - 1; i++) noteSent(a.chat, "other", start);
    const m = say(a, b, "one too many");
    await a.people.round();
    expect(stateOf(a, b, m)).toBe("waiting");
    a.skew = HOUR + MIN;
    seen(a, b);
    await talk(a, b);
    expect([texts(b, a), messages(b, a)[0]!.file!.state]).toEqual([["text", "one too many"], "done"]);
  });

  test("after a 429 nothing is sent for 5 minutes and nothing is lost", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    let calls = 0;
    a.fetch = (async () => (calls++, Response.json({ error: "rate limit", code: "rate-limited" }, { status: 429 }))) as unknown as typeof fetch;
    const m = say(a, b, "patience");
    await a.people.round();
    await a.people.round();
    expect([calls, stateOf(a, b, m)]).toEqual([1, "waiting"]);
    a.fetch = fetch;
    a.skew = REST_MS + 1;
    await talk(a, b);
    expect(texts(b, a)).toEqual(["patience"]);
  });
});

describe("who gets nothing", () => {
  test("blocked: the sender sees one tick, the blocker nothing", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const early = say(a, b, "on its way");
    await a.people.round();
    await blockDevice(b.ctx, b.db, a.id);
    await read(b);
    const m = say(a, b, "hello?");
    await talk(a, b);
    expect([stateOf(a, b, early), stateOf(a, b, m), texts(b, a)]).toEqual(["sent", "sent", []]);
  });

  test("unlinked: nothing goes out, the keys are deleted, old messages stay", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    say(a, b, "before");
    await talk(a, b);
    await unlinkDevice(a.ctx, a.db, b.id);
    const m = say(a, b, "after");
    await a.people.round();
    expect([stateOf(a, b, m), texts(a, b)]).toEqual(["failed", ["before", "after"]]);
    expect(a.chat.query("SELECT (SELECT COUNT(*) FROM own_prekeys) + (SELECT COUNT(*) FROM peer_prekeys) AS n").get()).toEqual({ n: 0 });
  });

  test("an older claude-manager there: only our hello goes, no manager gets it, and the page is told", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r);
    const m = say(a, b, "SECRETWORD");
    await a.people.round();
    expect(queued(r, b)).toBe(1);
    expect(await read(b, null)).toBe(1); // without the chat, the inbox does what 3.30 does: `open` refuses v 2
    expect(b.log.join()).toContain("unsupported version 2");
    expect(stateOf(a, b, m)).toBe("waiting");
    a.skew = 16 * MIN;
    seen(a, b);
    expect(ready(a, b)).toBe("old");
    quiet(a, b);
  });

  test("a clock two days ahead: the page is told; once it is right the chat works", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r);
    b.skew = 2 * DAY;
    await b.people.round();
    await read(a);
    expect(ready(a, b)).toBe("clock");
    b.skew = 0;
    say(b, a, "right again");
    await talk(a, b);
    a.skew = b.skew = 61_000;
    await talk(a, b);
    expect([ready(a, b), texts(a, b)]).toEqual(["ready", ["right again"]]);
  });
});

test("the loop in the host: a kick sends within a second, and nothing after it is stopped", async () => {
  const r = relay();
  const [a, b] = await chatting(r);
  expect(kickPeople()).toBe(false);
  const loop = startPeople(a.ctx);
  const until = async (ok: () => boolean) => { for (const end = Date.now() + 1000; !ok() && Date.now() < end; ) await Bun.sleep(10); return ok(); };
  await Bun.sleep(100); // the first round found nothing; the next one is 5 s away
  const m = say(a, b, "now");
  expect(kickPeople()).toBe(true);
  expect(await until(() => stateOf(a, b, m) === "sent")).toBe(true);
  loop.dispose();
  expect(kickPeople()).toBe(false);
  expect(fileOnWire(a.chat, b.id, true, "0".repeat(32))).toBeNull();
});
