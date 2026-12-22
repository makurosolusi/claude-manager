import { describe, expect, test } from "bun:test";
import { createCipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman } from "node:crypto";
import { b64, importBoxKey } from "../src/peers/peers.crypto.ts";
import type { Envelope } from "../src/peers/peers.types.ts";
import { makeHello, openControl, sealControl } from "../src/people/people.crypto.ts";
import { forgetKeys, helloDue, helloRow, offerKeys, saveHello, takePeerKeys } from "../src/people/people.db.ts";
import { resumeFiles } from "../src/people/people.files.ts";
import { applyDelete, MARKS_MAX, prunePeople } from "../src/people/people.prune.ts";
import { chatPage, markRead, patchChat, receiveContent, storeIncoming } from "../src/people/people.store.ts";
import { FILE_KEEP_FREE_BYTES, OPK_COUNT, type Control } from "../src/people/people.types.ts";
import { sendFile } from "./people.files.helpers.ts";
import { a, b, DAY, get, hello, id, msg, newParty, plenty, sealOne, T, useTwoDevices, write } from "./people.helpers.ts";

// What an independent review of the encryption found: each case is its reproduction.

useTwoDevices();
const YEARS = 5 * 365 * DAY;
const spendAll = (now: number) => { while (takePeerKeys(a.db, id(b), now)!.opk); };

describe("a relay that loses messages can't take the one-time keys away for good", () => {
  test("the first message without one brings new keys; what is on its way with an old one still opens", async () => {
    await hello(b, a);
    const onItsWay = await sealOne(write("on its way"));
    spendAll(T); // every other one was sealed and dropped by the relay
    await hello(a, b, T);
    expect(helloDue(b.db, id(a), T + DAY)).toBe(false); // b still counts 60 unused keys
    expect(await get(await sealOne(write("weak"), T + DAY), T + DAY)).toBe("new");
    expect(helloDue(b.db, id(a), T + DAY)).toBe(true);
    expect(await hello(b, a, T + DAY + 1)).toBe("saved");
    expect(takePeerKeys(a.db, id(b), T + DAY + 1)!.opk).not.toBeNull();
    expect(await get(onItsWay, T + DAY + 2)).toBe("new");
  });

  test("a repeat, a message with a key, and the fourth time in a day change nothing", async () => {
    await hello(b, a);
    await hello(a, b);
    const count = () => (b.db.query("SELECT COUNT(*) AS n FROM own_prekeys WHERE kind = 'opk'").get() as { n: number }).n;
    const weak = (n: number, at: number) => storeIncoming(b.db, id(a), { id: `message-${n}`, opk: 0, content: msg("x") }, at);
    for (let i = 1; i <= 6; i++) {
      const at = T + i * 3_600_000;
      expect(weak(i, at)).toBe("new");
      if (helloDue(b.db, id(a), at)) await offerKeys(b.db, id(a), at);
      expect(weak(i, at + 120_000)).toBe("known");
      expect(helloDue(b.db, id(a), at + 120_000)).toBe(false);
    }
    expect(count()).toBe(OPK_COUNT * 4); // three renewals, then no more
  });
});

describe("a wrong clock does not lock two people out", () => {
  test("own clock five years ahead once: the next hello after it is right again is taken", async () => {
    await offerKeys(b.db, id(a), T + YEARS);
    expect(await hello(b, a, T)).toBe("saved");
    expect(takePeerKeys(a.db, id(b), T)).not.toBeNull();
  });

  test("a refused hello stays refused when its time has come", async () => {
    const early = await makeHello(b.me, a.pub, await offerKeys(b.db, id(a), T + YEARS));
    expect(saveHello(a.db, id(b), early, T)).toBe("clock");
    expect(await hello(b, a, T)).toBe("saved");
    expect(saveHello(a.db, id(b), early, T + YEARS)).toBe("old");
  });

  test("a hello taken while our own clock was ahead does not shut out later ones; linking again starts clean", async () => {
    expect(await hello(b, a, T + YEARS)).toBe("saved");
    expect(await hello(b, a, T)).toBe("saved");
    expect(await hello(b, a, T + YEARS, T + YEARS)).toBe("old"); // that one never comes back
    b.db.run("DELETE FROM hello");
    await hello(b, a, T + 2 * YEARS);
    forgetKeys(a.db, id(b), T);
    expect(helloRow(a.db, id(b))!.peer_at).toBe(T);
    expect((await offerKeys(a.db, id(b), T)).ack).toBe(0); // their keys are gone here, whatever `peer_at` says
    expect(await hello(b, a, T + 1)).toBe("saved");
  });
});

describe("the relay sets neither time nor order", () => {
  test("a backdated envelope is not deleted by the keep days, and an unread one never is", async () => {
    await hello(b, a);
    patchChat(b.db, id(a), { keep: 7 });
    const env = { ...(await sealOne(write("important"))), at: 1 } as Envelope; // the relay adds `at`
    expect(await receiveContent(b.db, b.me, a.pub, env, T + 5, { dir: b.dir, free: plenty })).toBe("new");
    const shown = () => chatPage(b.db, id(a)).messages.map((m) => [m.text, m.at]);
    expect(prunePeople(b.db, T + 5, b.dir).messages).toBe(0);
    expect(prunePeople(b.db, T + 99 * DAY, b.dir).messages).toBe(0);
    expect(shown()).toEqual([["important", T]]); // the sender's time
    markRead(b.db, id(a), 1e9, T + 99 * DAY);
    expect(prunePeople(b.db, T + 99 * DAY, b.dir).messages).toBe(1);
  });

  test("a message that was held back is marked late; an impossible time gives way to the arrival", () => {
    const put = (n: number, at: number) => storeIncoming(b.db, id(a), { id: `message-${n}`, opk: 0, content: msg(`m${n}`, { n, at }) }, T);
    put(2, T - 10);
    put(1, T - 20);
    put(3, T + YEARS);
    put(4, 1);
    expect(chatPage(b.db, id(a)).messages.map((m) => [m.text, m.at, m.late ?? false])).toEqual([["m2", T - 10, false], ["m1", T - 20, true], ["m3", T, false], ["m4", T, false]]);
  });

  test("the sender numbers its messages per chat", async () => {
    await hello(b, a);
    for (const text of ["one", "two"]) expect(await get(await sealOne(write(text)))).toBe("new");
    expect(b.db.query("SELECT n FROM messages ORDER BY seq").all()).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

test("the relay can't tell read from delivered, or either from a delete", async () => {
  const len = async (c: Control) => (await sealControl(a.me, b.pub, "message-1", c)).ct.length;
  const all = await Promise.all(([{ t: "rcpt", items: [{ id: "message-1", s: "read" }] }, { t: "rcpt", items: [{ id: "message-1", s: "delivered" }] }, { t: "delete", id: "message-1" }] as Control[]).map(len));
  expect(new Set(all).size).toBe(1);
});

test("free disk is checked for every chunk", async () => {
  const f = await sendFile();
  const tight = () => FILE_KEEP_FREE_BYTES - 1;
  f.put(0);
  expect(f.put(1, f.chunk(1), tight)!.state).toBe("nospace");
  expect(f.put(1)).toBeNull();
  resumeFiles(b.db, id(a), b.dir, plenty);
  for (const i of [1, 2, 3]) f.put(i);
  expect(f.theirs().state).toBe("done");
});

test("deletes for made-up ids keep a limited number of rows", () => {
  storeIncoming(b.db, id(a), { id: "message-1", opk: 0, content: msg("real") }, T);
  for (let i = 0; i < MARKS_MAX + 20; i++) applyDelete(b.db, id(a), `made-up-${i}`, T, b.dir);
  expect(b.db.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: MARKS_MAX + 1 });
  expect(storeIncoming(b.db, id(a), { id: `made-up-${MARKS_MAX + 19}`, opk: 0, content: msg("x") }, T)).toBe("known");
});

test("control frames: a fixed vector built by hand from known keys", async () => {
  const der = (prefix: string, raw: Uint8Array) => Buffer.concat([Buffer.from(prefix, "hex"), raw]);
  const priv = (n: number) => der("302e020100300506032b656e04220420", new Uint8Array(32).fill(n));
  const pubOf = (n: number) => createPublicKey(createPrivateKey({ key: priv(n), format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32);
  const known = async (n: number) => {
    const p = await newParty();
    const boxPub = b64(pubOf(n));
    return { me: { ...p.me, boxPub, boxKey: await importBoxKey(b64(priv(n))) }, pub: { ...p.pub, boxPub } };
  };
  const [x, y] = [await known(0x41), await known(0x42)];
  const shared = diffieHellman({ privateKey: createPrivateKey({ key: priv(0x41), format: "der", type: "pkcs8" }), publicKey: createPublicKey({ key: der("302a300506032b656e032100", pubOf(0x42)), format: "der", type: "spki" }) });
  const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
  const prk = hmac(new Uint8Array(32), Buffer.concat([new Uint8Array(32).fill(0xff), shared]));
  const key = hmac(prk, Buffer.concat([Buffer.from("cm-people-control-v1"), Uint8Array.of(1)]));
  expect(key.toString("hex")).toBe("4a369e62abf87cec474d3ad366e80d8dc59408e3c32311cf8ada051cf81a05d4");
  const n = new Uint8Array(12).fill(9);
  const c = createCipheriv("aes-256-gcm", key, n);
  c.setAAD(Buffer.concat([Buffer.from(`cm-people-v1|${x.me.deviceId}|${y.me.deviceId}|message-1|${x.me.boxPub}|${y.me.boxPub}|`), Uint8Array.of(0)]));
  const ct = Buffer.concat([Uint8Array.of(0), c.update('{"t":"delete","id":"message-9"}'), c.final(), c.getAuthTag()]);
  expect(await openControl(y.me, x.pub, { v: 2, id: "message-1", from: x.me.deviceId, to: y.me.deviceId, n: b64(n), ct: b64(ct) })).toEqual({ t: "delete", id: "message-9" });
});
