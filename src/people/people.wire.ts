import { b64, unb64 } from "../peers/peers.crypto.ts";
import { cleanFileName } from "../peers/peers.files.ts";
import {
  CHUNK_BYTES, CHUNKS_MAX, CONTROL_ITEMS_MAX, FILE_MAX_BYTES, TEXT_MAX_CHARS, THUMB_MAX_BYTES, type Content, type Control, type FileHead, type Pre, type ReceiptItem,
} from "./people.types.ts";

// Reading what another device wrote, after it was decrypted (people.crypto.ts): only well-formed values come out, everything else is
// "not understood". Nothing here throws or logs, so no content can end up in an error.

const ID_MAX = 0xffffffff;
const OPKS_MAX = 200;
const CAPS_MAX = 20;
export const WIRE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const FILE_ID_RE = /^[0-9a-f]{32}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
export const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const CAP_RE = /^[a-z][a-z0-9-]{0,19}$/;

export const isInt = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const isTime = (v: unknown, min = 1): v is number => isInt(v, min, Number.MAX_SAFE_INTEGER);
export const isZero = (b: Uint8Array): boolean => b.reduce((acc, x) => acc | x, 0) === 0;
/** A usable raw 32-byte key in base64: its one canonical spelling, and not all zero. */
export function isKey32(s: unknown): s is string {
  if (typeof s !== "string" || !KEY_RE.test(s)) return false;
  const raw = unb64(s);
  return raw.length === 32 && b64(raw) === s && !isZero(raw);
}
export const isPreId = (id: unknown): id is number => isInt(id, 1, ID_MAX);
const isPre = (k: unknown): k is Pre => !!k && typeof k === "object" && isPreId((k as Pre).id) && isKey32((k as Pre).pub);
const isList = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length <= max;
const isWireId = (v: unknown): v is string => typeof v === "string" && WIRE_ID_RE.test(v);

/** What an authentic message holds; `unknown`: from a newer version or not well formed, so there is nothing to show. */
export type Opened = Content | { t: "unknown" };

export function readContent(c: Record<string, unknown> | null): Opened {
  if (c?.t !== "msg" || typeof c.text !== "string" || c.text.length > TEXT_MAX_CHARS || !isTime(c.at) || !isTime(c.n)) return { t: "unknown" };
  if (c.re !== undefined && !isWireId(c.re)) return { t: "unknown" };
  const file = c.file === undefined ? undefined : readFileHead(c.file);
  if (file === null || (!file && !c.text.trim())) return { t: "unknown" };
  return { t: "msg", at: c.at, n: c.n, text: c.text, ...(c.re === undefined ? {} : { re: c.re as string }), ...(file ? { file } : {}) };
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

/** A control frame, or null. The signature of a hello is not checked here. */
export function readControl(c: Record<string, unknown> | null): Control | null {
  if (c?.t === "hello") {
    const { at, ack, caps, spk, opks, sig } = c;
    if (!isTime(at) || !isTime(ack, 0) || !isList(caps, CAPS_MAX) || !caps.every((x) => typeof x === "string" && CAP_RE.test(x)) || typeof sig !== "string") return null;
    if (!isPre(spk) || !isList(opks, OPKS_MAX) || !opks.every(isPre)) return null;
    if (new Set(opks.map((k) => k.id)).size !== opks.length || new Set([spk.pub, ...opks.map((k) => k.pub)]).size !== opks.length + 1) return null;
    const pre = (k: Pre): Pre => ({ id: k.id, pub: k.pub });
    return { t: "hello", at, ack, caps: caps as string[], spk: pre(spk), opks: opks.map(pre), sig };
  }
  if (c?.t === "rcpt") {
    if (!isList(c.items, CONTROL_ITEMS_MAX)) return null;
    const items = c.items as (Partial<ReceiptItem> | null)[];
    if (!items.every((i) => isWireId(i?.id) && (i?.s === "delivered" || i?.s === "read"))) return null;
    return { t: "rcpt", items: items.map((i) => ({ id: i!.id!, s: i!.s! })) };
  }
  if (c?.t === "have") {
    if (typeof c.file !== "string" || !FILE_ID_RE.test(c.file) || !isTime(c.at) || !isList(c.missing, CHUNKS_MAX)) return null;
    const ok = c.missing.every((r) => Array.isArray(r) && r.length === 2 && isInt(r[0], 0, CHUNKS_MAX - 1) && isInt(r[1], r[0], CHUNKS_MAX - 1));
    return ok ? { t: "have", file: c.file, at: c.at, missing: c.missing as [number, number][] } : null;
  }
  return (c?.t === "delete" || c?.t === "cancel") && isWireId(c.id) ? { t: c.t, id: c.id } : null;
}
