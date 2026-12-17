import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { b64, canonicalId, deviceIdOf, open, seal, showId, sign, unb64, verify } from "../src/peers/peers.crypto.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import type { Identity } from "../src/peers/peers.types.ts";

let alice: Identity, bob: Identity, carol: Identity;
const dirs: string[] = [];
const make = async () => { const d = mkdtempSync(join(tmpdir(), "peers-cr-")); dirs.push(d); return ensureIdentity(d); };
beforeAll(async () => { alice = await make(); bob = await make(); carol = await make(); });
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test("X25519 generate + deriveBits agree on both sides (runtime supports it)", async () => {
  const a = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  const b = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  const x = await crypto.subtle.deriveBits({ name: "X25519", public: b.publicKey }, a.privateKey, 256);
  const y = await crypto.subtle.deriveBits({ name: "X25519", public: a.publicKey }, b.privateKey, 256);
  expect(b64(x)).toBe(b64(y));
});

test("seal then open round-trips between two devices", async () => {
  const env = await seal(alice, bob.deviceId, bob.boxPub, "m1", "hello bob 👋");
  expect(env).toMatchObject({ v: 1, id: "m1", from: alice.deviceId, to: bob.deviceId });
  expect(env.ct).not.toContain("hello");
  expect(await open(bob, alice.boxPub, env)).toBe("hello bob 👋");
});

test("a tampered ciphertext, id, sender or nonce is rejected", async () => {
  const env = await seal(alice, bob.deviceId, bob.boxPub, "m2", "secret");
  const ct = unb64(env.ct); ct[0] = (ct[0] ?? 0) ^ 1;
  await expect(open(bob, alice.boxPub, { ...env, ct: b64(ct) })).rejects.toThrow("m2");
  await expect(open(bob, alice.boxPub, { ...env, id: "m3" })).rejects.toThrow("failed to decrypt");
  await expect(open(bob, alice.boxPub, { ...env, from: carol.deviceId })).rejects.toThrow("failed to decrypt");
  const n = unb64(env.n); n[0] = (n[0] ?? 0) ^ 1;
  await expect(open(bob, alice.boxPub, { ...env, n: b64(n) })).rejects.toThrow("failed to decrypt");
});

test("a wrong recipient cannot open it, even when the envelope is re-addressed", async () => {
  const env = await seal(alice, bob.deviceId, bob.boxPub, "m4", "for bob");
  await expect(open(carol, alice.boxPub, env)).rejects.toThrow("not this device");
  await expect(open(carol, alice.boxPub, { ...env, to: carol.deviceId })).rejects.toThrow("failed to decrypt");
});

test("a wrong sender key and an unknown version are rejected", async () => {
  const env = await seal(alice, bob.deviceId, bob.boxPub, "m5", "x");
  await expect(open(bob, carol.boxPub, env)).rejects.toThrow("failed to decrypt");
  await expect(open(bob, alice.boxPub, { ...env, v: 2 })).rejects.toThrow("unsupported version");
});

test("every message gets a fresh nonce, so the same text never repeats as ciphertext", async () => {
  const envs = await Promise.all(Array.from({ length: 200 }, () => seal(alice, bob.deviceId, bob.boxPub, "same", "same text")));
  expect(new Set(envs.map((e) => e.n)).size).toBe(200);
  expect(new Set(envs.map((e) => e.ct)).size).toBe(200);
});

test("signatures verify, and fail for tampered data, another key or garbage", async () => {
  const sig = await sign(alice, "v1\nGET\n/x\n1\nabc");
  expect(await verify(alice.signPub, "v1\nGET\n/x\n1\nabc", sig)).toBe(true);
  expect(await verify(alice.signPub, "v1\nGET\n/x\n2\nabc", sig)).toBe(false);
  expect(await verify(bob.signPub, "v1\nGET\n/x\n1\nabc", sig)).toBe(false);
  expect(await verify(alice.signPub, "v1\nGET\n/x\n1\nabc", "not-base64!")).toBe(false);
  expect(await verify("short", "x", sig)).toBe(false);
});

test("device id is derived from the key and formats both ways", async () => {
  expect(await deviceIdOf(alice.signPub)).toBe(alice.deviceId);
  expect(await deviceIdOf(bob.signPub)).not.toBe(alice.deviceId);
  expect(showId(alice.deviceId)).toMatch(/^(\w{4}-){3}\w{4}$/);
  expect(canonicalId(showId(alice.deviceId).toLowerCase())).toBe(alice.deviceId);
});
