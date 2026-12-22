import { b64, sign, unb64, verify } from "../peers/peers.crypto.ts";
import { cleanFileName } from "../peers/peers.files.ts";
import { NONCE_BYTES, type Envelope, type Identity } from "../peers/peers.types.ts";
import {
  CHUNK_BYTES, CHUNKS_MAX, CONTROL_ITEMS_MAX, FILE_MAX_BYTES, FRAME, PEOPLE_VERSION, PLAIN_MAX_BYTES, TEXT_MAX_CHARS, THUMB_MAX_BYTES,
  type Content, type Control, type FileHead, type FrameKind, type Hello, type Pre, type ReceiptItem,
} from "./people.types.ts";

// Encryption of people chat (docs/plans/people-chat.md, section 2), over WebCrypto only. Content: Signal's X3DH run once per message
// with the pinned box keys as identity keys, then HKDF-SHA256 and AES-256-GCM. Control frames: the static key of the two devices.
// File chunks: a random key that travels inside the content. ct = base64(frame ‖ header ‖ AES-GCM); the header is in the AAD.
// Errors name the envelope id and a code, never content, names or keys: a JSON error, for one, quotes its input, so none is passed on.

type Bytes = Uint8Array<ArrayBuffer>;
/** A linked contact with its pinned keys (`Contact` fits). */
export interface PeerKeys { deviceId: string; signPub: string; boxPub: string }
/** An own prekey: `priv` is pkcs8. */
export interface OwnPre extends Pre { priv: string }

/**
 * version, recipient, sender, malformed: not for this function. weak-key: a public key that gives no secret. auth: changed on the way,
 * another sender, or other keys. signature: the hello is not signed by the pinned identity. too-large: over the size of one envelope.
 */
export type PeopleCryptoCode = "version" | "recipient" | "sender" | "malformed" | "weak-key" | "auth" | "signature" | "too-large";
export class PeopleCryptoError extends Error {
  constructor(readonly code: PeopleCryptoCode, message: string) {
    super(message);
  }
}

const INFO_CONTENT = "cm-people-v1";
const INFO_CONTROL = "cm-people-control-v1";
const HELLO_PREFIX = "cm-people-hello-v1";
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const PAD_BYTES = 256;
const ID_MAX = 0xffffffff;
const OPKS_MAX = 200;
const CAPS_MAX = 20;
/** Bytes before the ciphertext: frame 1, then content: EK 32, spk 4, opk 4; chunk: file 16, index 4. */
const HEAD_BYTES: Record<FrameKind, number> = { [FRAME.control]: 1, [FRAME.content]: 41, [FRAME.chunk]: 21 };

const DEVICE_RE = /^[0-9A-Z]{16}$/;
export const WIRE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const FILE_ID_RE = /^[0-9a-f]{32}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const CAP_RE = /^[a-z][a-z0-9-]{0,19}$/;

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

const concat = (...parts: Uint8Array[]): Bytes => new Uint8Array(Buffer.concat(parts));
const isInt = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isZero = (b: Uint8Array): boolean => b.reduce((acc, x) => acc | x, 0) === 0;
const u32 = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
};

// ---------------------------------------------------------------- primitives

/** X25519 (RFC 7748). A wrong length, an all-zero public key and an all-zero result (every low-order point) are refused. */
export async function dh(priv: CryptoKey, pub: Uint8Array): Promise<Bytes> {
  if (pub.length !== KEY_BYTES || isZero(pub)) throw new PeopleCryptoError("weak-key", "key agreement: not a usable public key");
  let out: Bytes;
  try {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(pub), "X25519", false, []);
    out = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: key }, priv, KEY_BYTES * 8));
  } catch {
    throw new PeopleCryptoError("weak-key", "key agreement: not a usable public key"); // the engine refuses a zero result itself
  }
  if (isZero(out)) throw new PeopleCryptoError("weak-key", "key agreement: the shared secret is zero");
  return out;
}

/** HKDF-SHA256 (RFC 5869), extract and expand. */
export async function hkdf(ikm: Bytes, salt: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, base, bytes * 8));
}

/** X3DH's KDF: HKDF over 32 bytes 0xFF and the DH results, zero salt. The inputs are wiped. */
async function kdf(dhs: Bytes[], info: string): Promise<CryptoKey> {
  const ikm = concat(new Uint8Array(KEY_BYTES).fill(0xff), ...dhs);
  const raw = await hkdf(ikm, new Uint8Array(KEY_BYTES), enc.encode(info), KEY_BYTES);
  const key = await aesKey(raw);
  for (const b of [ikm, raw, ...dhs]) b.fill(0);
  return key;
}

const aesKey = (raw: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
const importPriv = (pkcs8: string): Promise<CryptoKey> => crypto.subtle.importKey("pkcs8", unb64(pkcs8), "X25519", false, ["deriveBits"]);

/** A raw 32-byte key from base64; only its one canonical spelling is taken. */
function key32(s: unknown): Bytes {
  const raw = typeof s === "string" && KEY_RE.test(s) ? unb64(s) : null;
  if (raw?.length !== KEY_BYTES || b64(raw) !== s || isZero(raw)) throw new PeopleCryptoError("weak-key", "not a usable 32-byte key");
  return raw;
}
const isKey32 = (s: unknown): s is string => {
  try {
    return key32(s).length === KEY_BYTES;
  } catch {
    return false; // "not a key" is the answer
  }
};

/** A new prekey with a random id that is not in `taken`. The private half exists only in the returned value. */
export async function newPrekey(taken: ReadonlySet<number> = new Set()): Promise<OwnPre> {
  const pair = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  let id = 0;
  while (id === 0 || taken.has(id)) id = crypto.getRandomValues(new Uint32Array(1))[0]!;
  return { id, pub: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), priv: b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)) };
}

export const newFileKey = (): string => b64(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
export const newFileId = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
export const newMessageId = (): string => crypto.randomUUID();

// ---------------------------------------------------------------- the envelope

const aad = (from: string, to: string, id: string, fromBox: string, toBox: string, head: Uint8Array): Bytes =>
  concat(enc.encode(`${INFO_CONTENT}|${from}|${to}|${id}|${fromBox}|${toBox}|`), head);

async function sealFrame(me: Identity, to: PeerKeys, id: string, key: CryptoKey, head: Uint8Array, plain: Bytes): Promise<Envelope> {
  if (!WIRE_ID_RE.test(id) || !DEVICE_RE.test(to.deviceId) || to.deviceId === me.deviceId) throw new PeopleCryptoError("malformed", "seal: not a valid message or device id");
  if (plain.length > PLAIN_MAX_BYTES) throw new PeopleCryptoError("too-large", `seal ${id}: over ${PLAIN_MAX_BYTES} bytes`);
  const n = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: n, additionalData: aad(me.deviceId, to.deviceId, id, me.boxPub, to.boxPub, head) }, key, plain);
  return { v: PEOPLE_VERSION, id, from: me.deviceId, to: to.deviceId, n: b64(n), ct: b64(concat(head, new Uint8Array(ct))) };
}

export type Frame =
  | { kind: typeof FRAME.control }
  /** `opk` 0: sealed without a one-time key. */
  | { kind: typeof FRAME.content; ek: Bytes; spk: number; opk: number }
  | { kind: typeof FRAME.chunk; file: string; index: number };
interface Split { frame: Frame; head: Bytes; body: Bytes }

function split(env: Envelope): Split {
  const bad = () => new PeopleCryptoError("malformed", "envelope: not a people chat message");
  if (env?.v !== PEOPLE_VERSION) throw new PeopleCryptoError("version", "envelope: not the version of people chat");
  if (typeof env.id !== "string" || !WIRE_ID_RE.test(env.id) || typeof env.ct !== "string" || !B64_RE.test(env.ct)) throw bad();
  if (env.ct.length > Math.ceil(((PLAIN_MAX_BYTES + HEAD_BYTES[FRAME.content] + TAG_BYTES) * 4) / 3) + 4) throw new PeopleCryptoError("too-large", `envelope ${env.id}: too large`);
  const raw = unb64(env.ct);
  const kind = raw[0] as FrameKind;
  const len = HEAD_BYTES[kind];
  if (len === undefined || raw.length < len + TAG_BYTES) throw bad();
  const head = raw.slice(0, len);
  const at = (o: number) => new DataView(head.buffer).getUint32(o);
  const frame: Frame = kind === FRAME.control ? { kind }
    : kind === FRAME.content ? { kind, ek: head.slice(1, 33), spk: at(33), opk: at(37) }
    : { kind: FRAME.chunk, file: Buffer.from(head.slice(1, 17)).toString("hex"), index: at(17) };
  return { frame, head, body: raw.slice(len) };
}

/** Which frame and which keys an envelope names, to look those up. Nothing here is proven before it opens. */
export const peekFrame = (env: Envelope): Frame => split(env).frame;

function checkRoute(me: Identity, from: PeerKeys, env: Envelope): void {
  if (env.to !== me.deviceId) throw new PeopleCryptoError("recipient", `envelope ${env.id}: not for this device`);
  if (env.from !== from.deviceId || env.from === me.deviceId) throw new PeopleCryptoError("sender", `envelope ${env.id}: not from this contact`);
}

async function openFrame(me: Identity, from: PeerKeys, env: Envelope, key: CryptoKey, s: Split): Promise<Bytes> {
  const n = typeof env.n === "string" ? unb64(env.n) : new Uint8Array();
  if (n.length !== NONCE_BYTES) throw new PeopleCryptoError("malformed", `envelope ${env.id}: wrong nonce length`);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: n, additionalData: aad(env.from, env.to, env.id, from.boxPub, me.boxPub, s.head) }, key, s.body));
  } catch {
    throw new PeopleCryptoError("auth", `envelope ${env.id}: does not open (changed, another sender, or other keys)`);
  }
}

const wrongFrame = (env: Envelope) => new PeopleCryptoError("malformed", `envelope ${env.id}: another kind of frame`);

function parseJson(plain: Bytes): Record<string, unknown> | null {
  try {
    const v = JSON.parse(dec.decode(plain)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null; // the error would quote the content; the callers handle "not understood"
  }
}

// ---------------------------------------------------------------- content: X3DH per message

/** Seals one message with a new ephemeral key, the contact's signed prekey and (else null) one of its one-time keys, which is spent by this. */
export async function sealContent(me: Identity, to: PeerKeys, id: string, content: Content, keys: { spk: Pre; opk: Pre | null }): Promise<Envelope> {
  const { spk, opk } = keys;
  if (![spk.id, opk?.id ?? 1].every((x) => isInt(x, 1, ID_MAX))) throw new PeopleCryptoError("malformed", `seal ${id}: not a valid prekey id`);
  const spkPub = key32(spk.pub);
  const ek = (await crypto.subtle.generateKey("X25519", false, ["deriveBits"])) as CryptoKeyPair;
  const dhs = [await dh(me.boxKey, spkPub), await dh(ek.privateKey, key32(to.boxPub)), await dh(ek.privateKey, spkPub)];
  if (opk) dhs.push(await dh(ek.privateKey, key32(opk.pub)));
  const head = concat(Uint8Array.of(FRAME.content), new Uint8Array(await crypto.subtle.exportKey("raw", ek.publicKey)), u32(spk.id), u32(opk?.id ?? 0));
  return sealFrame(me, to, id, await kdf(dhs, INFO_CONTENT), head, padded(enc.encode(JSON.stringify(content))));
}

/** JSON filled up with spaces to a step of PAD_BYTES: the relay sees a rough size, not the length of a password. */
function padded(json: Bytes): Bytes {
  const out = new Uint8Array(Math.max(json.length, Math.min(Math.ceil(json.length / PAD_BYTES) * PAD_BYTES, PLAIN_MAX_BYTES))).fill(0x20);
  out.set(json);
  return out;
}

/** What an authentic message holds; `unknown`: from a newer version or not well formed, so there is nothing to show. */
export type Opened = Content | { t: "unknown" };

/**
 * Opens one message with the private prekeys its header names (`opk` null exactly when it names none). Whatever this returns is
 * proven to come from `from`: store it with `storeIncoming`, which deletes the one-time key. A throw proves nothing: delete no key.
 */
export async function openContent(me: Identity, from: PeerKeys, env: Envelope, keys: { spk: string; opk: string | null }): Promise<Opened> {
  const s = split(env);
  checkRoute(me, from, env);
  if (s.frame.kind !== FRAME.content) throw wrongFrame(env);
  if ((s.frame.opk === 0) !== (keys.opk === null)) throw new PeopleCryptoError("auth", `envelope ${env.id}: names other keys`);
  const spk = await importPriv(keys.spk);
  const dhs = [await dh(spk, key32(from.boxPub)), await dh(me.boxKey, s.frame.ek), await dh(spk, s.frame.ek)];
  if (keys.opk !== null) dhs.push(await dh(await importPriv(keys.opk), s.frame.ek));
  return readContent(parseJson(await openFrame(me, from, env, await kdf(dhs, INFO_CONTENT), s)));
}

function readContent(c: Record<string, unknown> | null): Opened {
  if (c?.t !== "msg" || typeof c.text !== "string" || c.text.length > TEXT_MAX_CHARS) return { t: "unknown" };
  if (c.re !== undefined && !(typeof c.re === "string" && WIRE_ID_RE.test(c.re))) return { t: "unknown" };
  const file = c.file === undefined ? undefined : readFileHead(c.file);
  if (file === null || (!file && !c.text.trim())) return { t: "unknown" };
  return { t: "msg", text: c.text, ...(c.re === undefined ? {} : { re: c.re as string }), ...(file ? { file } : {}) };
}

export const chunksOf = (size: number): number => Math.ceil(size / CHUNK_BYTES);

function readFileHead(raw: unknown): FileHead | null {
  const f = raw as Partial<FileHead> | null;
  if (!f || typeof f !== "object" || typeof f.id !== "string" || !FILE_ID_RE.test(f.id) || typeof f.name !== "string") return null;
  if (!isInt(f.size, 1, FILE_MAX_BYTES) || f.chunks !== chunksOf(f.size) || typeof f.sha256 !== "string" || !SHA_RE.test(f.sha256) || !isKey32(f.key)) return null;
  if (f.thumb !== undefined && !isThumb(f.thumb)) return null;
  return { id: f.id, name: cleanFileName(f.name) || "file", size: f.size, sha256: f.sha256, key: f.key, chunks: f.chunks, ...(f.thumb === undefined ? {} : { thumb: f.thumb }) };
}

/** A preview picture as base64, small enough to travel inside a message. */
export const isThumb = (t: unknown): t is string =>
  typeof t === "string" && t.length <= Math.ceil(THUMB_MAX_BYTES / 3) * 4 && B64_RE.test(t) && unb64(t).length <= THUMB_MAX_BYTES;

// ---------------------------------------------------------------- control: the static key

async function controlKey(me: Identity, peer: PeerKeys): Promise<CryptoKey> {
  return kdf([await dh(me.boxKey, key32(peer.boxPub))], INFO_CONTROL);
}

/** The exact text a hello's signature covers: both devices, so it can't be shown to anyone else, its time, and every key. */
const helloText = (from: string, to: string, h: Omit<Hello, "t" | "sig">): string =>
  [HELLO_PREFIX, from, to, h.at, h.caps.join(","), `${h.spk.id}:${h.spk.pub}`, h.opks.map((k) => `${k.id}:${k.pub}`).join(",")].join("|");

/** Makes the hello for one contact, signed by this device's identity. */
export async function makeHello(me: Identity, to: PeerKeys, h: Omit<Hello, "t" | "sig">): Promise<Hello> {
  const pub = (k: Pre): Pre => ({ id: k.id, pub: k.pub }); // an own prekey carries its private half: only these two fields may travel
  const clean = { at: h.at, caps: [...h.caps], spk: pub(h.spk), opks: h.opks.map(pub) };
  return { t: "hello", ...clean, sig: await sign(me, helloText(me.deviceId, to.deviceId, clean)) };
}

export async function sealControl(me: Identity, to: PeerKeys, id: string, c: Control): Promise<Envelope> {
  return sealFrame(me, to, id, await controlKey(me, to), Uint8Array.of(FRAME.control), enc.encode(JSON.stringify(c)));
}

/**
 * Opens a control frame; null for an authentic one this version does not know. A hello is returned only when the contact's pinned
 * signing key signed it for this device; whether it is newer than the last one is checked by `saveHello`.
 */
export async function openControl(me: Identity, from: PeerKeys, env: Envelope): Promise<Control | null> {
  const s = split(env);
  checkRoute(me, from, env);
  if (s.frame.kind !== FRAME.control) throw wrongFrame(env);
  const c = readControl(parseJson(await openFrame(me, from, env, await controlKey(me, from), s)));
  if (c?.t === "hello" && !(await verify(from.signPub, helloText(from.deviceId, me.deviceId, c), c.sig))) {
    throw new PeopleCryptoError("signature", `envelope ${env.id}: the hello is not signed by this contact`);
  }
  return c;
}

const isPre = (k: unknown): k is Pre => !!k && typeof k === "object" && isInt((k as Pre).id, 1, ID_MAX) && isKey32((k as Pre).pub);
const isList = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length <= max;
const isWireId = (v: unknown): v is string => typeof v === "string" && WIRE_ID_RE.test(v);

function readControl(c: Record<string, unknown> | null): Control | null {
  if (c?.t === "hello") {
    const { at, caps, spk, opks, sig } = c;
    if (!isInt(at, 1, Number.MAX_SAFE_INTEGER) || !isList(caps, CAPS_MAX) || !caps.every((x) => typeof x === "string" && CAP_RE.test(x)) || typeof sig !== "string") return null;
    if (!isPre(spk) || !isList(opks, OPKS_MAX) || !opks.every(isPre)) return null;
    if (new Set(opks.map((k) => k.id)).size !== opks.length || new Set([spk.pub, ...opks.map((k) => k.pub)]).size !== opks.length + 1) return null;
    const pre = (k: Pre): Pre => ({ id: k.id, pub: k.pub });
    return { t: "hello", at, caps: caps as string[], spk: pre(spk), opks: opks.map(pre), sig };
  }
  if (c?.t === "rcpt") {
    if (!isList(c.items, CONTROL_ITEMS_MAX)) return null;
    const items = c.items as (Partial<ReceiptItem> | null)[];
    if (!items.every((i) => isWireId(i?.id) && (i?.s === "delivered" || i?.s === "read"))) return null;
    return { t: "rcpt", items: items.map((i) => ({ id: i!.id!, s: i!.s! })) };
  }
  if (c?.t === "have") {
    if (typeof c.file !== "string" || !FILE_ID_RE.test(c.file) || !isList(c.missing, CHUNKS_MAX)) return null;
    const ok = c.missing.every((r) => Array.isArray(r) && r.length === 2 && isInt(r[0], 0, CHUNKS_MAX - 1) && isInt(r[1], r[0], CHUNKS_MAX - 1));
    return ok ? { t: "have", file: c.file, missing: c.missing as [number, number][] } : null;
  }
  return (c?.t === "delete" || c?.t === "cancel") && isWireId(c.id) ? { t: c.t, id: c.id } : null;
}

// ---------------------------------------------------------------- file chunks: the file's own key

/** Seals chunk `index` of file `file` (its wire id). A chunk sent again gets a new nonce. */
export async function sealChunk(me: Identity, to: PeerKeys, id: string, file: { id: string; key: string }, index: number, bytes: Bytes): Promise<Envelope> {
  if (!FILE_ID_RE.test(file.id) || !isInt(index, 0, CHUNKS_MAX - 1) || bytes.length === 0) throw new PeopleCryptoError("malformed", `seal ${id}: not a valid chunk`);
  const head = concat(Uint8Array.of(FRAME.chunk), Buffer.from(file.id, "hex"), u32(index));
  return sealFrame(me, to, id, await aesKey(key32(file.key)), head, bytes);
}

/** Opens a chunk with the key of the file its header names. */
export async function openChunk(me: Identity, from: PeerKeys, env: Envelope, key: string): Promise<{ file: string; index: number; bytes: Bytes }> {
  const s = split(env);
  checkRoute(me, from, env);
  if (s.frame.kind !== FRAME.chunk) throw wrongFrame(env);
  return { file: s.frame.file, index: s.frame.index, bytes: await openFrame(me, from, env, await aesKey(key32(key)), s) };
}
