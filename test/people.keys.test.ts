import { describe, expect, test } from "bun:test";
import { b64, unb64 } from "../src/peers/peers.crypto.ts";
import { makeHello, sealContent } from "../src/people/people.crypto.ts";
import { compactDb, forgetKeys, helloDue, helloRow, offerKeys, ownKeys, saveHello, takePeerKeys } from "../src/people/people.db.ts";
import { prunePeople } from "../src/people/people.prune.ts";
import { chatList, chatPage, storeIncoming } from "../src/people/people.store.ts";
import { OPK_COUNT } from "../src/people/people.types.ts";
import { a, b, DAY, get, hello, id, msg, onDisk, sealOne, T, texts, THIRD, useTwoDevices, write } from "./people.helpers.ts";

useTwoDevices();

/** One-time private keys `b` has for `a`. */
const opksLeft = () => (b.db.query("SELECT COUNT(*) AS n FROM own_prekeys WHERE device = ? AND kind = 'opk'").get(id(a)) as { n: number }).n;
const opkPrivs = () => (b.db.query("SELECT priv FROM own_prekeys WHERE kind = 'opk'").all() as { priv: string }[]).map((r) => r.priv);
/** The part of a pkcs8 key that is only this key (the start is the same for all). */
const secretPart = (priv: string) => priv.slice(24, 60);

describe("one-time keys", () => {
  test("a message arrives once; its private key is gone from the database and the disk", async () => {
    expect(await hello(b, a)).toBe("saved");
    expect(opksLeft()).toBe(OPK_COUNT);
    const env = await sealOne(write("halo"));
    const used = ownKeys(b.db, id(a), new DataView(unb64(env.ct).buffer).getUint32(33), new DataView(unb64(env.ct).buffer).getUint32(37))!.opk!;
    expect(onDisk(b)).toContain(secretPart(used));
    expect(await get(env)).toBe("new");
    expect(texts(b, a)).toEqual(["halo"]);
    expect(opksLeft()).toBe(OPK_COUNT - 1);
    compactDb(b.db);
    expect(onDisk(b)).not.toContain(secretPart(used));
    expect(await get(env)).toBe("known"); // the relay delivers it again
    expect(texts(b, a)).toEqual(["halo"]);
  });

  test("after every key was used, none is left on the disk; text goes on with the signed prekey", async () => {
    await hello(b, a);
    const privs = opkPrivs();
    expect(privs.every((p) => onDisk(b).includes(secretPart(p)))).toBe(true);
    for (let i = 0; i < OPK_COUNT; i++) expect(await get(await sealOne(write(`m${i}`)))).toBe("new");
    expect(opksLeft()).toBe(0);
    compactDb(b.db); // the daily step: without it about 1 key in 500 is still readable
    const disk = onDisk(b);
    expect(privs.filter((p) => disk.includes(secretPart(p)))).toEqual([]);
    expect(takePeerKeys(a.db, id(b), T)!.opk).toBeNull();
    const last = await sealOne(write("without"));
    expect(await get(last)).toBe("new");
    expect(await get(last)).toBe("known"); // no key is used up here: the id alone stops the replay
    expect(texts(b, a).at(-1)).toBe("without");
  });

  test("a one-time key opens one message only", async () => {
    await hello(b, a);
    const keys = takePeerKeys(a.db, id(b), T)!;
    const env = (msgId: string) => sealContent(a.me, b.pub, msgId, msg(msgId), keys);
    const [one, two] = [await env("message-1"), await env("message-2")];
    expect(await get(one)).toBe("new");
    expect(await get(two)).toBe("no-key");
    // also when both were opened before either was stored
    const opk = takePeerKeys(a.db, id(b), T)!.opk!.id;
    expect(storeIncoming(b.db, id(a), { id: "message-3", opk, content: msg("x") }, T)).toBe("new");
    expect(storeIncoming(b.db, id(a), { id: "message-4", opk, content: msg("x") }, T)).toBe("used");
    expect(texts(b, a)).toEqual(["message-1", "x"]);
  });

  test("key and message go together: when storing fails, the key stays", async () => {
    await hello(b, a);
    const env = await sealOne(write("halo"));
    b.db.run("CREATE TRIGGER boom BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'crash'); END");
    await expect(get(env)).rejects.toThrow("crash");
    expect(opksLeft()).toBe(OPK_COUNT);
    b.db.run("DROP TRIGGER boom");
    expect(await get(env)).toBe("new");
    expect(opksLeft()).toBe(OPK_COUNT - 1);
  });

  test("a message sealed again uses up its second key too, but a forged copy uses up none", async () => {
    await hello(b, a);
    const m = write("halo");
    const [one, two, three] = [await sealOne(m), await sealOne(m), await sealOne(m)];
    expect(await get(one)).toBe("new");
    const forged = unb64(three.ct);
    forged[60]! ^= 1;
    await expect(get({ ...three, ct: b64(forged) })).rejects.toThrow("does not open");
    expect(opksLeft()).toBe(OPK_COUNT - 1);
    expect(await get(two)).toBe("known");
    expect(opksLeft()).toBe(OPK_COUNT - 2);
    expect(texts(b, a)).toEqual(["halo"]);
  });

  test("keys belong to one contact", async () => {
    await hello(b, a);
    const k = takePeerKeys(a.db, id(b), T)!;
    expect(ownKeys(b.db, id(a), k.spk.id, k.opk!.id)).not.toBeNull();
    expect(ownKeys(b.db, THIRD, k.spk.id, k.opk!.id)).toBeNull();
    expect(ownKeys(b.db, id(a), k.opk!.id, k.opk!.id)).toBeNull(); // a one-time key is not a signed prekey
  });
});

describe("hello", () => {
  test("an older or repeated hello is refused, and a spent key never comes back", async () => {
    const make = async (now: number) => makeHello(b.me, a.pub, await offerKeys(b.db, id(a), now));
    const [h1, h2] = [await make(T), await make(T + 1)];
    expect(saveHello(a.db, id(b), h2, T + 1)).toBe("saved");
    const spent = takePeerKeys(a.db, id(b), T)!.opk!;
    expect([h1, h2].map((h) => saveHello(a.db, id(b), h, T + 2))).toEqual(["old", "old"]);
    expect(saveHello(a.db, id(b), await make(T + 5), T + 5)).toBe("saved"); // newer, and still lists that key: nothing arrived there yet
    const seen = new Set<number>();
    for (let k = takePeerKeys(a.db, id(b), T)!; k.opk; k = takePeerKeys(a.db, id(b), T)!) seen.add(k.opk.id);
    expect(seen.size).toBe(OPK_COUNT - 1);
    expect(seen.has(spent.id)).toBe(false);
  });

  test("a clock that went back does not lock a device out; one over a day ahead is refused, and the page is told", async () => {
    const chat = () => chatList(a.db, [{ device: id(b), name: "B", link: "linked", online: true, lastSeen: T }]).chats[0]!;
    expect(await hello(b, a, T + DAY + 1, T)).toBe("clock");
    expect(chat()).toMatchObject({ ready: "clock", caps: [] });
    expect(takePeerKeys(a.db, id(b), T)).toBeNull();
    expect(await hello(b, a, T, T + 2)).toBe("saved"); // the clock is right again
    expect(chat()).toMatchObject({ ready: "ready", caps: ["text", "file"] });
    // back by less than a day: `at` still grows, so the hello is taken
    expect((await offerKeys(b.db, id(a), T - DAY)).at).toBe(T + 1);
    // Back by 90 days: from here "the last one was made by a clock far ahead" looks the same, and there the last one has to be ignored.
    // So `at` is the clock's; that hello is refused as old, and the first one after the clock is right again is taken.
    expect(await hello(b, a, T - 90 * DAY, T + 3)).toBe("old");
    expect(takePeerKeys(a.db, id(b), T + 3)).not.toBeNull();
    expect(await hello(b, a, T + 4)).toBe("saved");
  });

  test("16 days after their last hello a message waits; the age counts from the hello's own time", async () => {
    await hello(b, a, T, T + 3 * DAY); // it lay at the relay for 3 days
    expect(takePeerKeys(a.db, id(b), T + 16 * DAY - 1)).not.toBeNull();
    expect(takePeerKeys(a.db, id(b), T + 16 * DAY)).toBeNull();
    await hello(b, a, T + 17 * DAY);
    expect(takePeerKeys(a.db, id(b), T + 17 * DAY)).not.toBeNull();
  });

  test("a message sealed on the last of the 16 days still opens after 14 days at the relay; at 30 days the old key is gone", async () => {
    await hello(b, a);
    const last = T + 16 * DAY - 1;
    const env = await sealOne(write("late"), last);
    await offerKeys(b.db, id(a), T + 8 * DAY); // a new signed prekey since, but its hello got lost
    prunePeople(b.db, last + 14 * DAY, b.dir);
    const old = () => b.db.query("SELECT 1 FROM own_prekeys WHERE kind = 'spk' AND made_at = ?").get(T);
    expect(old()).not.toBeNull();
    expect(await get(env, last + 14 * DAY)).toBe("new");
    expect(prunePeople(b.db, T + 30 * DAY, b.dir).keys).toBe(1);
    expect(old()).toBeNull();
  });

  test("when a hello is due", async () => {
    const dueAt = (...ms: number[]) => ms.map((x) => helloDue(b.db, id(a), T + x));
    expect(dueAt(0)).toEqual([true]);
    const first = await offerKeys(b.db, id(a), T);
    expect(dueAt(1, DAY - 1, DAY)).toEqual([false, false, true]); // no answer: daily
    a.db.run("INSERT INTO hello (device, peer_at, caps) VALUES (?, ?, '[]')", [id(b), T]); // they have ours
    await hello(a, b, T + 5);
    expect(helloRow(b.db, id(a))!.owes).toBe(0);
    expect(dueAt(DAY, 7 * DAY - 1, 7 * DAY)).toEqual([false, false, true]); // a new signed prekey weekly
    const dropTo = (n: number) => b.db.run("DELETE FROM own_prekeys WHERE kind = 'opk' AND id NOT IN (SELECT id FROM own_prekeys WHERE kind = 'opk' LIMIT ?)", [n]);
    dropTo(20);
    expect(dueAt(6)).toEqual([false]);
    dropTo(19);
    expect(dueAt(6)).toEqual([true]);
    const next = await offerKeys(b.db, id(a), T + 6);
    expect([next.opks.length, next.spk]).toEqual([OPK_COUNT, first.spk]);
    expect(dueAt(DAY + 6)).toEqual([false]);
  });

  test("a hello that says they lack our keys: ours goes again with the same keys, 60 s apart, five times a day", async () => {
    const MIN = 60_000;
    const first = await offerKeys(b.db, id(a), T);
    /** Their hello says `ack: 0` each time: ours are held back. */
    const theirs = async (at: number) => {
      saveHello(b.db, id(a), await makeHello(a.me, b.pub, { ...(await offerKeys(a.db, id(b), at)), ack: 0 }), at);
      return helloDue(b.db, id(a), at);
    };
    expect(await theirs(T + 1)).toBe(false); // the two first hellos cross each other
    expect(helloDue(b.db, id(a), T + MIN)).toBe(true);
    let sent = 0;
    for (let t = T + MIN; t < T + DAY; t += 10 * MIN) {
      if (!(await theirs(t))) continue;
      const again = await offerKeys(b.db, id(a), t);
      expect([again.spk, again.opks]).toEqual([first.spk, first.opks]);
      expect(helloDue(b.db, id(a), t + MIN)).toBe(false);
      sent++;
    }
    expect(sent).toBe(5);
    expect(opksLeft()).toBe(OPK_COUNT);
    expect(await theirs(T + DAY + MIN)).toBe(true); // the next day
    await offerKeys(b.db, id(a), T + DAY + MIN);
    expect(saveHello(b.db, id(a), await makeHello(a.me, b.pub, { ...(await offerKeys(a.db, id(b), T + 2 * DAY)), ack: T }), T + 2 * DAY)).toBe("saved");
    expect(helloDue(b.db, id(a), T + 2 * DAY)).toBe(false); // they have them now
  });

  test("a message for a key we lack asks for a new hello", async () => {
    await hello(b, a);
    await hello(a, b);
    const env = await sealOne(write("halo"));
    b.db.run("DELETE FROM own_prekeys WHERE kind = 'opk'");
    await offerKeys(b.db, id(a), T + 2); // as after a restored backup: other keys than the ones we gave out
    expect(helloDue(b.db, id(a), T + 2 * DAY)).toBe(false);
    expect(await get(env, T + 2 * DAY)).toBe("no-key");
    expect(helloDue(b.db, id(a), T + 2 * DAY)).toBe(true);
  });

  test("unlinking deletes every key but keeps the hello time, so no old hello comes back", async () => {
    await hello(b, a);
    write("halo");
    forgetKeys(a.db, id(b), T);
    expect(takePeerKeys(a.db, id(b), T)).toBeNull();
    expect(a.db.query("SELECT COUNT(*) AS n FROM peer_prekeys").get()).toEqual({ n: 0 });
    expect(helloRow(a.db, id(b))!.peer_at).toBe(T);
    expect(chatPage(a.db, id(b)).messages[0]!.state).toBe("failed");
  });
});
