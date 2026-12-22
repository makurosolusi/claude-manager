import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeHello } from "../src/people/people.crypto.ts";
import { offerKeys, openPeopleDb, peopleDbPath, peopleDir, saveHello } from "../src/people/people.db.ts";
import { fileRow, filesDir, stageFile } from "../src/people/people.files.ts";
import { createPeople } from "../src/people/people.host.ts";
import { noteSent, outQueue, sentWithin } from "../src/people/people.out.ts";
import { deleteMessage, prunePeople } from "../src/people/people.prune.ts";
import { ALL_PER_DAY } from "../src/people/people.send.ts";
import { addOutgoing, markRead, patchChat } from "../src/people/people.store.ts";
import { CHUNK_BYTES, FILE_KEEP_FREE_BYTES } from "../src/people/people.types.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { chatting, linkedPair, messages, read, ready, relay, say, seen, stateOf, talk, texts, useRelay, type Person } from "./people.flow.helpers.ts";
import type { Relay } from "./peers.link.helpers.ts";

// What the second review found in the transport: outages, wrong clocks, full disks, lost ends, old databases.

useRelay();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const plenty = () => 100 * 1024 ** 3;
const attach = (p: Person, chunks: number) => stageFile(p.chat, "x.bin", new Uint8Array(CHUNK_BYTES * chunks).fill(7), p.now(), p.dir, plenty).id;
const lose = (r: Relay) => void r.server.db.query("DELETE FROM peer_msg").run();
const sentRows = (p: Person) => (p.chat.query("SELECT COUNT(*) AS n FROM sent").get() as { n: number }).n;
/** A relay that can't be reached, with the error `code` Bun gives, or none for a timeout. */
const down = (code?: string) => (async () => { throw Object.assign(new Error("down"), code ? { code } : { name: "TimeoutError" }); }) as unknown as typeof fetch;
const tryRound = async (p: Person) => { try { await p.people.round(); } catch { /* the relay is away: the loop waits and tries again */ } };

describe("a relay that is away", () => {
  test("hours without a connection use up nothing: the queue goes out at once afterwards", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    a.chat.query("DELETE FROM sent").run();
    for (const t of ["one", "two", "three"]) say(a, b, t);
    a.fetch = (() => fetch("http://127.0.0.1:1/")) as unknown as typeof fetch; // a port nobody listens on
    for (let i = 0; i < 120; i++) await tryRound(a);
    expect(sentRows(a)).toBe(0);
    a.fetch = fetch;
    await talk(a, b);
    expect(texts(b, a)).toEqual(["one", "two", "three"]);
  });

  test("a request without an answer may have arrived: it counts, but only once for the whole outage", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    a.chat.query("DELETE FROM sent").run();
    const m = say(a, b, "maybe");
    a.fetch = down();
    for (let i = 0; i < 50; i++) await tryRound(a);
    expect(sentRows(a)).toBe(1);
    a.fetch = fetch;
    await talk(a, b);
    expect([texts(b, a), stateOf(a, b, m)]).toEqual([["maybe"], "delivered"]);
  });
});

describe("traces of a clock that was ahead", () => {
  test("sent rows, the rest and the next try from the future stop nothing, and pruning removes them", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const m = say(a, b, "free again");
    const later = a.now() + 400 * DAY;
    noteSent(a.chat, Array(ALL_PER_DAY).fill("chunk"), later);
    a.chat.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('rest-until', ?)").run(String(later));
    a.chat.query("UPDATE out SET next_at = ? WHERE id = ?").run(later, m);
    await talk(a, b);
    expect(texts(b, a)).toEqual(["free again"]);
    prunePeople(a.chat, a.now(), a.dir);
    expect(a.chat.query("SELECT COUNT(*) AS n FROM sent WHERE at > ?").get(a.now())).toEqual({ n: 0 });
    expect(sentWithin(a.chat, "other", HOUR, a.now())).toBeGreaterThan(0);
  });

  test("a clock that jumps 40 days while the relay is away deletes nothing", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    say(a, b, "keep me");
    await talk(a, b);
    markRead(b.chat, a.id, 1e9, b.now());
    patchChat(b.chat, a.id, { keep: 7 });
    const keys = () => (b.chat.query("SELECT COUNT(*) AS n FROM own_prekeys").get() as { n: number }).n;
    const before = keys();
    for (const pruned of [true, false]) { // after a pruning, and with a read of the inbox still unused
      await read(b);
      if (pruned) await b.people.round();
      b.skew = 40 * DAY;
      b.chat.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('rest-until', ?)").run(String(b.now() + MIN)); // nothing is sent, so no error stops the round
      await b.people.round();
      expect(texts(b, a)).toEqual(["keep me"]);
      expect(keys()).toBeGreaterThanOrEqual(before);
      b.skew = 0;
      b.restart();
    }
  });

  test("a refused hello delivered again does not say \"clock\" again", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r);
    const [meA, meB] = [await ensureIdentity(a.dir), await ensureIdentity(b.dir)];
    const pub = { deviceId: a.id, signPub: meA.signPub, boxPub: meA.boxPub };
    const make = async (at: number) => makeHello(meB, pub, await offerKeys(b.chat, a.id, at));
    const early = await make(a.now() + 5 * DAY);
    expect(saveHello(a.chat, b.id, early, a.now())).toBe("clock");
    expect(saveHello(a.chat, b.id, await make(a.now()), a.now())).toBe("saved");
    expect(saveHello(a.chat, b.id, early, a.now())).toBe("old");
    expect(ready(a, b)).toBe("ready");
  });
});

describe("files", () => {
  /** `b` with a disk the test can fill. */
  const smallDisk = (b: Person) => {
    const disk = { free: plenty() };
    b.people = createPeople({ ...b.ctx, now: b.now, free: () => disk.free });
    return disk;
  };

  test("two files on a full disk: no report without news, one when there is room again", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const disk = smallDisk(b);
    await b.people.round();
    for (const n of [41, 2]) say(a, b, "", attach(a, n));
    disk.free = plenty();
    await a.people.round();
    disk.free = FILE_KEEP_FREE_BYTES - 1; // it fills up while they are on their way
    b.chat.query("DELETE FROM sent").run();
    await read(b);
    b.chat.query("UPDATE files SET state = 'moving' WHERE rowid = (SELECT MAX(rowid) FROM files)").run(); // the second got no chunk yet
    await b.people.round();
    b.chat.run("CREATE TABLE reports (body TEXT)");
    b.chat.run(`CREATE TRIGGER count_reports AFTER INSERT ON out WHEN NEW.body LIKE '{"t":"have"%' BEGIN INSERT INTO reports VALUES (NEW.body); END`);
    const reports = () => (b.chat.query("SELECT COUNT(*) AS n FROM reports").get() as { n: number }).n;
    for (let i = 0; i < 60; i++) {
      b.skew += MIN;
      await b.people.round();
    }
    expect(reports()).toBe(0);
    disk.free = plenty();
    await b.people.round();
    await b.people.round();
    expect(reports()).toBe(1); // only for the file that goes on
    a.skew = b.skew;
    seen(a, b);
    await talk(a, b);
    expect(messages(b, a).map((m) => m.file!.state)).toEqual(["done", "done"]);
  });

  test("a lost cancel: the next chunk of a dead file is answered with another", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, 60);
    say(a, b, "", file);
    await a.people.round();
    await read(b);
    b.chat.query("UPDATE files SET state = 'cancelled', key = NULL").run(); // cancelled there, and the frame that said so was lost
    b.restart();
    a.skew = b.skew = HOUR + MIN;
    seen(a, b);
    a.chat.query("UPDATE files SET sent = have").run();
    await a.people.round();
    await read(b);
    expect(outQueue(b.chat, a.id).map((o) => (JSON.parse(o.body!) as { t: string }).t).filter((t) => t === "cancel")).toEqual(["cancel"]); // one for 40 chunks
    await talk(a, b);
    expect(fileRow(a.chat, file)!.state).toBe("cancelled");
  });

  test("a file whose message comes hours late still arrives; one whose message never comes is cancelled", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const [late, never] = [attach(a, 2), attach(a, 2)];
    const m = say(a, b, "late", late);
    await a.people.round();
    r.server.db.query(`DELETE FROM peer_msg WHERE msg_id = '${m}'`).run(); // the announcement is lost, the chunks come
    const hours = async (n: number) => {
      a.skew = b.skew = n * (HOUR + MIN);
      seen(a, b);
      await talk(a, b);
    };
    await talk(a, b);
    expect(messages(b, a)).toEqual([]);
    for (const n of [1, 2]) await hours(n);
    expect(messages(b, a).map((x) => x.file!.state)).toEqual(["done"]);
    // this one is known here only: its message is deleted there without a word reaching us
    const gone = say(a, b, "", never);
    await a.people.round();
    a.chat.query("DELETE FROM out WHERE id = ?").run(gone);
    r.server.db.query(`DELETE FROM peer_msg WHERE msg_id = '${gone}'`).run();
    for (const n of [3, 4, 5]) await hours(n);
    expect(fileRow(a.chat, never)!.state).toBe("moving"); // not given up while the message could still come
    for (const n of [6, 7]) await hours(n);
    expect(fileRow(a.chat, never)!.state).toBe("cancelled");
  });

  test("a receiver that never confirms: five more tries, then \"Not sent\"; trying again starts it anew", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const file = attach(a, 3);
    const m = say(a, b, "", file);
    await a.people.round();
    lose(r);
    a.chat.query("DELETE FROM out WHERE id = ?").run(m);
    let chunks = 0;
    for (let n = 1; n <= 12; n++) {
      a.skew = n * (HOUR + MIN);
      seen(a, b);
      await a.people.round();
      chunks += (r.server.db.query("SELECT COUNT(*) AS n FROM peer_msg WHERE length(ct) > 60000").get() as { n: number }).n;
      lose(r);
    }
    expect([chunks, stateOf(a, b, m)]).toEqual([15, "failed"]);
    addOutgoing(a.chat, b.id, { retry: m }, a.now());
    b.skew = a.skew;
    await talk(a, b);
    expect([messages(b, a)[0]!.file!.state, stateOf(a, b, m), fileRow(a.chat, file)!.state]).toEqual(["done", "delivered", "done"]);
  });

  test("deleted here only while nothing is confirmed: given up quietly in the end", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const m = say(a, b, "", attach(a, 1));
    await a.people.round();
    deleteMessage(a.chat, b.id, m, { mine: true }, a.dir);
    for (let n = 1; n <= 8; n++) {
      lose(r);
      a.skew = n * (HOUR + MIN);
      seen(a, b);
      await a.people.round();
    }
    prunePeople(a.chat, a.now(), a.dir);
    expect(readdirSync(filesDir(a.dir))).toEqual([]);
  });

  test("a file that can't be read for a moment is tried again; one that is gone, or stays unreadable, is cancelled", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const [passing, gone, stuck] = [attach(a, 1), attach(a, 1), attach(a, 1)];
    const path = (id: string) => join(filesDir(a.dir), id);
    chmodSync(path(passing), 0o000);
    say(a, b, "", passing);
    await a.people.round();
    expect(fileRow(a.chat, passing)!.state).toBe("moving");
    chmodSync(path(passing), 0o600);
    rmSync(path(gone));
    chmodSync(path(stuck), 0o000);
    for (const f of [gone, stuck]) say(a, b, "", f);
    await talk(a, b);
    expect([passing, gone, stuck].map((f) => fileRow(a.chat, f)!.state)).toEqual(["done", "cancelled", "moving"]);
    a.skew = 11 * MIN;
    await a.people.round();
    expect(fileRow(a.chat, stuck)!.state).toBe("cancelled");
  });
});

describe("keys and queue", () => {
  test("a message that was sealed without a one-time key remembers it", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const weak = () => a.chat.query("SELECT weak FROM messages ORDER BY seq").all().map((x) => (x as { weak: number }).weak);
    say(a, b, "strong");
    await a.people.round();
    a.chat.query("UPDATE peer_prekeys SET spent = 1 WHERE kind = 'opk'").run();
    say(a, b, "weak");
    await a.people.round();
    expect(weak()).toEqual([0, 1]);
    await talk(a, b);
    expect(texts(b, a)).toEqual(["strong", "weak"]);
  });

  test("a message lost four times gets new tries with a new hello", async () => {
    const r = relay();
    const [a, b] = await chatting(r);
    const m = say(a, b, "in the end");
    for (let n = 1; n <= 6; n++) {
      await a.people.round();
      lose(r);
      a.skew = n * (HOUR + MIN);
      seen(a, b);
    }
    await talk(a, b);
    expect(stateOf(a, b, m)).toBe("sent"); // no tries left
    a.skew = b.skew = 7 * DAY + HOUR; // the weekly hello
    seen(a, b);
    await talk(a, b);
    await talk(a, b);
    expect([texts(b, a), stateOf(a, b, m)]).toEqual([["in the end"], "delivered"]);
  });

  test("a hello counts as said only together with its place in the queue", async () => {
    const r = relay();
    const [a, b] = await linkedPair(r);
    a.chat.run("CREATE TRIGGER boom BEFORE INSERT ON out BEGIN SELECT RAISE(ABORT, 'crash'); END");
    await expect(a.people.round()).rejects.toThrow("crash");
    expect(a.chat.query("SELECT COUNT(*) AS n FROM hello WHERE own_at IS NOT NULL").get()).toEqual({ n: 0 });
    a.chat.run("DROP TRIGGER boom");
    await a.people.round();
    await read(b);
    expect(ready(b, a)).toBe("ready");
  });
});

describe("a database of an older layout", () => {
  const old = (rows: number) => {
    const dir = mkdtempSync(join(tmpdir(), "cm-people-old-"));
    mkdirSync(filesDir(dir), { recursive: true });
    writeFileSync(join(filesDir(dir), "a".repeat(32)), "old file");
    const db = new Database(peopleDbPath(dir), { create: true });
    db.run("CREATE TABLE messages (seq INTEGER PRIMARY KEY, text TEXT)");
    for (let i = 0; i < rows; i++) db.run("INSERT INTO messages (text) VALUES ('SECRETWORD')");
    db.close();
    return dir;
  };
  const works = (dir: string, log: string[]) => {
    const db = openPeopleDb(dir, (l) => log.push(l));
    addOutgoing(db, "B".repeat(16), { text: "new" }, 1);
    db.close();
    openPeopleDb(dir, (l) => log.push(l)).close();
  };

  test("without messages it is made anew", () => {
    const dir = old(0), log: string[] = [];
    works(dir, log);
    expect([log, readdirSync(peopleDir(dir)).sort()]).toEqual([[], ["chat.db", "files"]]);
    rmSync(dir, { recursive: true });
  });

  test("with messages it is moved aside with its files, never deleted, and one line says so without content", () => {
    const dir = old(2), log: string[] = [];
    works(dir, log);
    const names = readdirSync(peopleDir(dir)).sort();
    const aside = names.find((n) => n.startsWith("chat.db.old-"))!, files = names.find((n) => n.startsWith("files.old-"))!;
    expect(names).toEqual(["chat.db", aside, files].sort());
    expect(readFileSync(join(peopleDir(dir), aside), "latin1")).toContain("SECRETWORD");
    expect(existsSync(join(peopleDir(dir), files, "a".repeat(32)))).toBe(true);
    expect(log).toHaveLength(1);
    expect(log[0]).not.toContain("SECRETWORD");
    rmSync(dir, { recursive: true });
  });

  test("one from a newer claude-manager is left alone", () => {
    const dir = old(1);
    const db = new Database(peopleDbPath(dir));
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => openPeopleDb(dir)).toThrow("newer claude-manager");
    expect(readdirSync(peopleDir(dir)).sort()).toEqual(["chat.db", "files"]);
    rmSync(dir, { recursive: true });
  });
});
