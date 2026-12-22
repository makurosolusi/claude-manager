import { beforeAll, describe, expect, test } from "bun:test";
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, type KeyObject } from "node:crypto";
import { b64, deviceIdOf, generateKeys, importBoxKey, importSignKey, open as openV1, seal as sealV1, sign, unb64 } from "../src/peers/peers.crypto.ts";
import type { Envelope, Identity } from "../src/peers/peers.types.ts";
import {
  dh, hkdf, makeHello, newFileId, newFileKey, newMessageId, newPrekey, openChunk, openContent, openControl, peekFrame, PeopleCryptoError,
  sealChunk, sealContent, sealControl, type OwnPre, type PeerKeys, type PeopleCryptoCode,
} from "../src/people/people.crypto.ts";
import { CHUNK_BYTES, FRAME, PLAIN_MAX_BYTES, type Content, type Control, type Hello } from "../src/people/people.types.ts";
import { isThumb } from "../src/people/people.wire.ts";

// The expected bytes are made here with node:crypto, step by step from RFC 7748, RFC 5869 and X3DH, not with the module's own code.

const hex = (s: string) => new Uint8Array(Buffer.from(s.replace(/\s/g, ""), "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
/** pkcs8 of a raw X25519 private key. */
const pkcs8 = (raw: Uint8Array) => b64(Buffer.concat([hex("302e020100300506032b656e04220420"), raw]));
const nodePriv = (raw: Uint8Array): KeyObject => createPrivateKey({ key: Buffer.from(pkcs8(raw), "base64"), format: "der", type: "pkcs8" });
const nodePub = (raw: Uint8Array): KeyObject => createPublicKey({ key: Buffer.concat([hex("302a300506032b656e032100"), raw]), format: "der", type: "spki" });
const pubOf = (raw: Uint8Array) => new Uint8Array(createPublicKey(nodePriv(raw)).export({ format: "der", type: "spki" }).subarray(-32));
const nodeDh = (priv: Uint8Array, pub: Uint8Array) => diffieHellman({ privateKey: nodePriv(priv), publicKey: nodePub(pub) });
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
/** HKDF for 32 bytes: one expand block. */
const nodeHkdf32 = (ikm: Uint8Array, info: string) => hmac(hmac(new Uint8Array(32), ikm), Buffer.concat([Buffer.from(info), Uint8Array.of(1)]));
const x3dhKey = (dhs: Uint8Array[]) => nodeHkdf32(Buffer.concat([new Uint8Array(32).fill(0xff), ...dhs]), "cm-people-v1");

const fixed = (n: number) => new Uint8Array(32).fill(n);

interface Party { me: Identity; pub: PeerKeys }
async function party(boxPriv?: Uint8Array): Promise<Party> {
  const k = await generateKeys();
  if (boxPriv) Object.assign(k, { boxPriv: pkcs8(boxPriv), boxPub: b64(pubOf(boxPriv)) });
  const deviceId = await deviceIdOf(k.signPub);
  const me = { deviceId, name: "x", signPub: k.signPub, boxPub: k.boxPub, hiddenProjects: [], signKey: await importSignKey(k.signPriv), boxKey: await importBoxKey(k.boxPriv) };
  return { me, pub: { deviceId, signPub: k.signPub, boxPub: k.boxPub } };
}

let alice: Party, bob: Party, eve: Party, spk: OwnPre, opk: OwnPre;
beforeAll(async () => {
  [alice, bob, eve] = [await party(), await party(), await party()];
  [spk, opk] = [await newPrekey(), await newPrekey()];
});

const ID = "message-0001";
const says = (text: string): Content => ({ t: "msg", at: 1_800_000_000_000, n: 1, text });
const MSG = says("halo Nabila 👋");
const code = async (p: Promise<unknown>): Promise<PeopleCryptoCode | "opened"> => {
  try {
    await p;
    return "opened";
  } catch (err) {
    if (err instanceof PeopleCryptoError) return err.code;
    throw err;
  }
};
const sealed = (c: Content = MSG, withOpk = true, id = ID) => sealContent(alice.me, bob.pub, id, c, { spk, opk: withOpk ? opk : null });
const openIt = (env: Envelope, keys = { spk: spk.priv, opk: opk.priv as string | null }) => openContent(bob.me, alice.pub, env, keys);
const flip = (env: Envelope, byte: number): Envelope => {
  const raw = unb64(env.ct);
  raw[byte]! ^= 1;
  return { ...env, ct: b64(raw) };
};

describe("the parts against their RFCs", () => {
  test("X25519: RFC 7748 section 5.2 and 6.1", async () => {
    const run = async (scalar: string, u: string) => toHex(await dh(await importBoxKey(pkcs8(hex(scalar))), hex(u)));
    expect(await run("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4", "e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"))
      .toBe("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552");
    expect(await run("4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d", "e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493"))
      .toBe("95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957");
    expect(await run("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a", "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"))
      .toBe("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
  });

  test("HKDF-SHA256: RFC 5869 test cases 1 and 3", async () => {
    const ikm = hex("0b".repeat(22));
    expect(toHex(await hkdf(ikm, hex("000102030405060708090a0b0c"), hex("f0f1f2f3f4f5f6f7f8f9"), 42)))
      .toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
    expect(toHex(await hkdf(ikm, new Uint8Array(), new Uint8Array(), 42)))
      .toBe("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8");
  });

  test("all-zero, low-order and wrong-length public keys give no secret", async () => {
    const priv = bob.me.boxKey;
    const lowOrder = ["0100000000000000000000000000000000000000000000000000000000000000", "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
      "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"];
    for (const pub of [new Uint8Array(32), ...lowOrder.map(hex), new Uint8Array(31).fill(9), new Uint8Array(33).fill(9), new Uint8Array()]) expect(await code(dh(priv, pub))).toBe("weak-key");
  });
});

describe("content: X3DH per message", () => {
  const [ikA, ikB, spkB, opkB, ekA] = [1, 2, 3, 4, 5].map((n) => fixed(n + 0x40)) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];

  test("opens a message built by hand from known keys, with and without a one-time key", async () => {
    const [a, b] = [await party(ikA), await party(ikB)];
    for (const withOpk of [true, false]) {
      const dhs = [nodeDh(ikA, pubOf(spkB)), nodeDh(ekA, pubOf(ikB)), nodeDh(ekA, pubOf(spkB)), ...(withOpk ? [nodeDh(ekA, pubOf(opkB))] : [])];
      const head = Buffer.concat([Uint8Array.of(1), pubOf(ekA), hex("00000007"), hex(withOpk ? "01020304" : "00000000")]);
      const n = new Uint8Array(12).fill(9);
      const c = createCipheriv("aes-256-gcm", x3dhKey(dhs), n);
      c.setAAD(Buffer.concat([Buffer.from(`cm-people-v1|${a.me.deviceId}|${b.me.deviceId}|${ID}|${b64(pubOf(ikA))}|${b64(pubOf(ikB))}|`), head]));
      const ct = Buffer.concat([head, c.update(JSON.stringify(MSG)), c.final(), c.getAuthTag()]);
      const env: Envelope = { v: 2, id: ID, from: a.me.deviceId, to: b.me.deviceId, n: b64(n), ct: b64(ct) };
      expect(peekFrame(env)).toEqual({ kind: 1, ek: pubOf(ekA), spk: 7, opk: withOpk ? 0x01020304 : 0 } as never);
      expect(await openContent(b.me, a.pub, env, { spk: pkcs8(spkB), opk: withOpk ? pkcs8(opkB) : null })).toEqual(MSG);
    }
  });

  test("the key of those known keys never changes (frozen vector)", () => {
    const dhs = [nodeDh(ikA, pubOf(spkB)), nodeDh(ekA, pubOf(ikB)), nodeDh(ekA, pubOf(spkB)), nodeDh(ekA, pubOf(opkB))];
    expect(toHex(x3dhKey(dhs))).toBe("9f7337c286c66ec60fdbb48107567535a57af3892765c8d8670a21a9fa8eccd7");
  });

  test("what it seals opens with the same steps by hand", async () => {
    const [a, b] = [await party(ikA), await party(ikB)];
    const env = await sealContent(a.me, b.pub, ID, MSG, { spk: { id: 7, pub: b64(pubOf(spkB)) }, opk: { id: 8, pub: b64(pubOf(opkB)) } });
    const raw = unb64(env.ct);
    const ek = raw.slice(1, 33);
    const d = createDecipheriv("aes-256-gcm", x3dhKey([nodeDh(spkB, pubOf(ikA)), nodeDh(ikB, ek), nodeDh(spkB, ek), nodeDh(opkB, ek)]), unb64(env.n));
    d.setAAD(Buffer.concat([Buffer.from(`cm-people-v1|${env.from}|${env.to}|${ID}|${a.me.boxPub}|${b.me.boxPub}|`), raw.slice(0, 41)]));
    d.setAuthTag(raw.slice(-16));
    expect(JSON.parse(Buffer.concat([d.update(raw.slice(41, -16)), d.final()]).toString())).toEqual(MSG);
    expect(toHex(raw.slice(33, 41))).toBe("0000000700000008");
  });

  test("round trip; every message has its own ephemeral key and nonce", async () => {
    const [x, y] = [await sealed(), await sealed()];
    expect(await openIt(x)).toEqual(MSG);
    expect(await openIt(await sealed(MSG, false), { spk: spk.priv, opk: null })).toEqual(MSG);
    expect(unb64(x.ct).slice(1, 33)).not.toEqual(unb64(y.ct).slice(1, 33));
    expect(x.n).not.toBe(y.n);
  });

  test("any changed part is refused: each header field, body, tag, nonce, id", async () => {
    const env = await sealed();
    const last = unb64(env.ct).length - 1;
    for (const at of [2, 20, 33, 36, 37, 40, 41, 60, last]) expect(await code(openIt(flip(env, at)))).toBe("auth");
    expect(await code(openIt({ ...env, id: "message-0002" }))).toBe("auth");
    const n = unb64(env.n);
    n[0]! ^= 1;
    expect(await code(openIt({ ...env, n: b64(n) }))).toBe("auth");
    expect(await code(openIt({ ...env, n: b64(n.slice(1)) }))).toBe("malformed");
    expect(await code(openIt(flip(env, 0)))).toBe("malformed"); // frame 1 becomes 0
  });

  test("a message can't be passed off as one without a one-time key", async () => {
    const env = await sealed();
    const raw = unb64(env.ct);
    raw.fill(0, 37, 41);
    expect(await code(openIt({ ...env, ct: b64(raw) }, { spk: spk.priv, opk: null }))).toBe("auth");
    expect(await code(openIt(env, { spk: spk.priv, opk: null }))).toBe("auth");
  });

  test("another sender, recipient or prekey is refused", async () => {
    const env = await sealed();
    expect(await code(openContent(bob.me, eve.pub, env, { spk: spk.priv, opk: opk.priv }))).toBe("sender");
    expect(await code(openContent(bob.me, { ...alice.pub, boxPub: eve.pub.boxPub }, env, { spk: spk.priv, opk: opk.priv }))).toBe("auth");
    const forged = await sealContent(eve.me, bob.pub, ID, MSG, { spk, opk });
    expect(await code(openIt({ ...forged, from: alice.me.deviceId }))).toBe("auth");
    expect(await code(openContent(eve.me, alice.pub, env, { spk: spk.priv, opk: opk.priv }))).toBe("recipient");
    expect(await code(openContent(eve.me, alice.pub, { ...env, to: eve.me.deviceId }, { spk: spk.priv, opk: opk.priv }))).toBe("auth");
    expect(await code(openIt(env, { spk: spk.priv, opk: (await newPrekey()).priv }))).toBe("auth");
    expect(await code(openIt(env, { spk: (await newPrekey()).priv, opk: opk.priv }))).toBe("auth");
  });

  test("the manager chat and the people chat refuse each other's version", async () => {
    await expect(openV1(bob.me, alice.pub.boxPub, await sealed())).rejects.toThrow("unsupported version 2");
    expect(await code(openIt(await sealV1(alice.me, bob.pub.deviceId, bob.pub.boxPub, ID, "x")))).toBe("version");
  });

  test("unusable prekeys are refused before anything is sealed", async () => {
    const zero = b64(new Uint8Array(32)), short = b64(new Uint8Array(31).fill(1)), low = b64(Uint8Array.of(1, ...new Uint8Array(31)));
    for (const pub of [zero, short, low, "", "x".repeat(44)]) {
      expect(await code(sealContent(alice.me, bob.pub, ID, MSG, { spk: { id: 1, pub }, opk }))).toBe("weak-key");
      expect(await code(sealContent(alice.me, bob.pub, ID, MSG, { spk, opk: { id: 1, pub } }))).toBe("weak-key");
    }
    expect(await code(sealContent(alice.me, bob.pub, ID, MSG, { spk, opk: { ...opk, id: 0 } }))).toBe("malformed");
    expect(await code(sealContent(alice.me, alice.pub, ID, MSG, { spk, opk }))).toBe("malformed");
    const env = await sealed();
    const raw = unb64(env.ct);
    raw.fill(0, 1, 33); // an all-zero ephemeral key
    expect(await code(openIt({ ...env, ct: b64(raw) }))).toBe("weak-key");
  });

  test("the length on the wire does not tell a letter from a password", async () => {
    const len = async (text: string) => (await sealed(says(text))).ct.length;
    expect(await len("a")).toBe(await len("p".repeat(60)));
    expect(await len("a")).toBeLessThan(await len("p".repeat(300)));
    expect(unb64((await sealed(says("a"))).ct).length).toBe(41 + 256 + 16);
  });

  test("the largest message fits the relay's 64 KiB; a larger one is refused", async () => {
    const thumb = b64(new Uint8Array(12 * 1024));
    const file = { id: newFileId(), name: "a.png", size: 5, sha256: "a".repeat(64), key: newFileKey(), chunks: 1, thumb };
    const big: Content = { ...says("漢".repeat(8000)), file };
    const env = await sealed(big);
    expect(env.ct.length + env.n.length).toBeLessThan(64 * 1024);
    expect(await openIt(env)).toEqual(big);
    expect(await code(sealed(says("\u0001".repeat(8000))))).toBe("too-large");
  });

  test("authentic but not understood: unknown, never an error with its content", async () => {
    const good = { id: newFileId(), name: "a.txt", size: 5, sha256: "a".repeat(64), key: newFileKey(), chunks: 1 };
    const odd: unknown[] = [{ t: "secret", value: "hunter2" }, { ...says("x"), text: 3 }, says("  "), says("x".repeat(8001)), { ...says("x"), re: "../../x" }, { ...says("x"), at: 0 }, { ...says("x"), n: 1.5 }, "hunter2", null,
      ...[{ id: "../../etc/passwd" }, { size: 0 }, { size: 11e6 }, { size: 1.5 }, { chunks: 2 }, { sha256: "x" }, { key: "x" }, { thumb: b64(new Uint8Array(13_000)) }].map((x) => ({ ...says(""), file: { ...good, ...x } }))];
    for (const c of odd) expect(await openIt(await sealed(c as Content))).toEqual({ t: "unknown" });
    const named = (await openIt(await sealed({ ...says(""), file: { ...good, name: "../../.ssh/‮gnp.exe" } }))) as Extract<Content, { t: "msg" }>;
    expect(named.file!.name).toBe("gnp.exe");
  });
});

describe("control: static key", () => {
  const ctl = (c: unknown, from = alice) => sealControl(from.me, bob.pub, ID, c as Control);
  const hello = async (over: Partial<Hello> = {}) => makeHello(alice.me, bob.pub, { at: 5, ack: 0, caps: ["text"], spk, opks: [opk], ...over });

  test("a signed hello opens and carries no private key", async () => {
    const h = await hello();
    expect(JSON.stringify(h)).not.toContain(spk.priv);
    expect(JSON.stringify(h)).not.toContain(opk.priv);
    expect(await openControl(bob.me, alice.pub, await ctl(h))).toEqual(h);
  });

  test("a hello whose keys, time, caps or addressee the contact did not sign is refused", async () => {
    const h = await hello();
    const other = await newPrekey();
    const pub = { id: other.id, pub: other.pub };
    const changed: Hello[] = [{ ...h, at: 6 }, { ...h, ack: 4 }, { ...h, caps: ["text", "file"] }, { ...h, spk: pub }, { ...h, opks: [pub] }, { ...h, opks: [] }, { ...h, spk: { ...h.spk, id: h.spk.id === 1 ? 2 : 1 } }, { ...h, sig: "" }];
    for (const x of changed) expect(await code(openControl(bob.me, alice.pub, await ctl(x)))).toBe("signature");
    const forEve = await makeHello(alice.me, eve.pub, { at: 5, ack: 0, caps: ["text"], spk, opks: [opk] });
    expect(await code(openControl(bob.me, alice.pub, await ctl(forEve)))).toBe("signature");
    // someone who only stole alice's encryption key can't sign: the pinned signing key decides
    const byEve = { ...h, sig: await sign(eve.me, "anything") };
    expect(await code(openControl(bob.me, alice.pub, await ctl(byEve)))).toBe("signature");
  });

  test("malformed hellos and unknown controls are null", async () => {
    const h = await hello();
    const odd: unknown[] = [{ t: "party" }, { ...h, at: 0 }, { ...h, at: "5" }, { ...h, caps: ["a|b"] }, { ...h, opks: [h.opks[0], h.opks[0]] }, { ...h, spk: { id: 0, pub: spk.pub } },
      { ...h, spk: { id: 1, pub: b64(new Uint8Array(32)) } }, { ...h, opks: [{ id: 9, pub: b64(new Uint8Array(31).fill(3)) }] }, { ...h, opks: [{ id: 9, pub: h.spk.pub }] },
      { t: "rcpt", items: [{ id: "../x", s: "read" }] }, { t: "rcpt", items: [{ id: ID, s: "failed" }] }, { t: "have", file: "f", missing: [] }, { t: "have", file: newFileId(), missing: [[3, 2]] },
      { t: "have", file: newFileId(), missing: [[0, 1e9]] }, { t: "delete", id: "" }, [], 3];
    for (const c of odd) expect(await openControl(bob.me, alice.pub, await ctl(c))).toBeNull();
  });

  test("receipts, progress, delete and cancel open; changed or from another they don't", async () => {
    const file = newFileId();
    const all: Control[] = [{ t: "rcpt", items: [{ id: ID, s: "read" }] }, { t: "have", file, at: 7, missing: [[0, 3], [7, 7]] }, { t: "have", file, at: 8, missing: [] },{ t: "delete", id: ID }, { t: "cancel", id: file }];
    for (const c of all) expect(await openControl(bob.me, alice.pub, await ctl(c))).toEqual(c);
    const env = await ctl(all[0]);
    expect(await code(openControl(bob.me, alice.pub, flip(env, 5)))).toBe("auth");
    expect(await code(openControl(bob.me, alice.pub, { ...env, id: newMessageId() }))).toBe("auth");
    expect(await code(openControl(bob.me, alice.pub, { ...(await ctl(all[0], eve)), from: alice.me.deviceId }))).toBe("auth");
    expect(await code(openControl(alice.me, bob.pub, { ...env, from: bob.me.deviceId, to: alice.me.deviceId }))).toBe("auth"); // sent back to its sender
    expect(await code(openContent(bob.me, alice.pub, env, { spk: spk.priv, opk: null }))).toBe("malformed");
  });
});

describe("file chunks", () => {
  test("a full chunk fits the relay and opens; another index, file, key or sender does not", async () => {
    const file = { id: newFileId(), key: newFileKey() };
    const bytes = new Uint8Array(CHUNK_BYTES).fill(7);
    const env = await sealChunk(alice.me, bob.pub, newMessageId(), file, 218, bytes);
    expect(env.ct.length + env.n.length).toBeLessThan(64 * 1024);
    expect(peekFrame(env)).toEqual({ kind: FRAME.chunk, file: file.id, index: 218 });
    expect(await openChunk(bob.me, alice.pub, env, file.key)).toEqual({ file: file.id, index: 218, bytes });
    for (const at of [1, 16, 17, 20, 21, 500]) expect(await code(openChunk(bob.me, alice.pub, flip(env, at), file.key))).toBe("auth");
    expect(await code(openChunk(bob.me, alice.pub, env, newFileKey()))).toBe("auth");
    expect(await code(openChunk(bob.me, alice.pub, env, "short"))).toBe("weak-key");
    expect(await code(openChunk(bob.me, eve.pub, env, file.key))).toBe("sender");
    expect(await code(sealChunk(alice.me, bob.pub, ID, file, 219, bytes))).toBe("malformed");
    expect(await code(sealChunk(alice.me, bob.pub, ID, file, 0, new Uint8Array(PLAIN_MAX_BYTES + 1)))).toBe("too-large");
  });
});

test("garbage envelopes are refused and no error quotes them", async () => {
  const env = await sealed();
  const odd = [{ ...env, ct: "hunter2!" }, { ...env, ct: b64(Uint8Array.of(9, 9, 9)) }, { ...env, ct: b64(new Uint8Array(50).fill(1)) }, { ...env, ct: "" }, { ...env, ct: "A".repeat(70_000) }, { ...env, id: "hunter2|x" }, { ...env, v: 3 }, null, {}];
  for (const e of odd) {
    try {
      peekFrame(e as Envelope);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PeopleCryptoError);
      expect((err as Error).message).not.toContain("hunter2");
    }
  }
});

test("prekeys: random ids, none taken twice; previews are small base64", async () => {
  const taken = new Set<number>();
  for (let i = 0; i < 50; i++) taken.add((await newPrekey(taken)).id);
  expect(taken.size).toBe(50);
  expect(taken.has(0)).toBe(false);
  expect([isThumb("QUJD"), isThumb("no spaces"), isThumb(""), isThumb(3)]).toEqual([true, false, false, false]);
});
