import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { b64, unb64 } from "./peers.crypto.ts";
import { ensurePeersDir, peersDir } from "./peers.identity.ts";

// Small files sent inside a chat message (inline, so the relay and its 64 KiB envelope stay as they are). Only png, jpg, txt, md
// and json up to 32 KiB, and the content must be what the name says: a ".png" that is not a PNG is refused. Received files are
// kept under <app dir>/peers/files/<sha256> (file 0600, folder 0700). Everything here came from another device: a manager is told
// a file exists, never handed its bytes unasked, and nothing is ever rendered as HTML; the owner's page fetches a file by its hash
// (serveFile), typed by its bytes, and shows an image only through a blob URL after checking it again.

export const FILE_MAX = 32 * 1024;
export const FILE_NAME_MAX = 120;
export type FileType = "image/png" | "image/jpeg" | "text/plain" | "text/markdown" | "application/json";
export const TYPE_OF_EXT: Readonly<Record<string, FileType>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", txt: "text/plain", md: "text/markdown", json: "application/json" };
const SHA_RE = /^[0-9a-f]{64}$/;

/** A file as it travels in ChatMsg.data.file and as the store keeps it. */
export interface FileRef { name: string; type: FileType; sha256: string; size: number }
export type FileCheck = { ok: true; name: string; type: FileType } | { ok: false; reason: string };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const startsWith = (b: Uint8Array, sig: readonly number[]): boolean => b.length >= sig.length && sig.every((v, i) => b[i] === v);
const decoder = new TextDecoder("utf-8", { fatal: true });

/** The text of `bytes` when they are UTF-8 with no control characters but tab, newline and carriage return; else null. */
function asText(bytes: Uint8Array): string | null {
  let s: string;
  try {
    s = decoder.decode(bytes);
  } catch {
    return null; // not UTF-8: not a text file
  }
  return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s) ? null : s;
}

/** What the bytes really are, from their content alone. */
export function sniff(bytes: Uint8Array): "png" | "jpeg" | "text" | null {
  if (startsWith(bytes, PNG)) return "png";
  if (startsWith(bytes, JPEG)) return "jpeg";
  return asText(bytes) === null ? null : "text";
}

/** Control characters, and the bidi and zero-width marks that can make "gnp.exe" read as "exe.png". */
const UNSAFE_NAME_CHARS = /[\x00-\x1f\x7f-\x9f؜​-‏‪-‮⁠-⁩﻿]/g;
/** One clean line for a file name: no folders, no control or bidi characters, at most FILE_NAME_MAX characters. */
export const cleanFileName = (name: string): string =>
  (name.split(/[\\/]/).pop() ?? "").replace(UNSAFE_NAME_CHARS, " ").replace(/\s+/g, " ").trim().slice(-FILE_NAME_MAX);

/** Checks a file before it is sent or kept: size, an allowed extension, and content that matches it. */
export function checkFile(rawName: string, bytes: Uint8Array): FileCheck {
  const name = cleanFileName(rawName);
  if (!bytes.length) return { ok: false, reason: "the file is empty" };
  if (bytes.length > FILE_MAX) return { ok: false, reason: `a file holds at most ${FILE_MAX / 1024} KiB` };
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  const type = TYPE_OF_EXT[ext];
  if (!type) return { ok: false, reason: "only png, jpg, txt, md and json files can be sent" };
  const kind = sniff(bytes);
  const fits = type === "image/png" ? kind === "png" : type === "image/jpeg" ? kind === "jpeg" : kind === "text";
  if (!fits) return { ok: false, reason: `the content of ${name} is not ${ext}` };
  if (type === "application/json") {
    try {
      JSON.parse(asText(bytes)!);
    } catch {
      return { ok: false, reason: `${name} is not valid JSON` };
    }
  }
  return { ok: true, name, type };
}

export const sha256Hex = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export const filesDir = (dir = appDir()): string => join(peersDir(dir), "files");
/** The stored path of a file; throws on anything but a sha256 so a peer's value can never point elsewhere. */
export function filePath(sha: string, dir = appDir()): string {
  if (!SHA_RE.test(sha)) throw new Error(`peers file: "${sha.slice(0, 80)}" is not a sha256`);
  return join(filesDir(dir), sha);
}

/** Keeps checked bytes under their hash (written once; the same file again changes nothing). */
export function storeFile(bytes: Uint8Array, dir = appDir()): string {
  const sha = sha256Hex(bytes);
  ensurePeersDir(dir);
  const folder = filesDir(dir);
  assertTestWriteSafe(folder);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const path = filePath(sha, dir);
  if (existsSync(path) && sha256Hex(new Uint8Array(readFileSync(path))) === sha) return sha;
  // Written whole or not at all: a crash mid-write leaves only a temp file, never a broken one under the hash.
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, path);
  return sha;
}

/** A stored file, only when it is still what its hash and type say; null when missing or changed. Opening it is the owner's call. */
export function readStoredFile(ref: Pick<FileRef, "sha256" | "type" | "name">, dir = appDir()): Uint8Array | null {
  const path = filePath(ref.sha256, dir);
  if (!existsSync(path)) return null;
  const bytes = new Uint8Array(readFileSync(path));
  const c = checkFile(ref.name, bytes);
  return sha256Hex(bytes) === ref.sha256 && c.ok && c.type === ref.type ? bytes : null;
}

/** A file as it travels inside a message: its reference plus the bytes in base64. */
export type SendFile = FileRef & { b64: string };
const B64_MAX = Math.ceil(FILE_MAX / 3) * 4;

/** The file part of a message to send: checked here, inline as base64. Throws with the reason when the file may not be sent. */
export function attachment(name: string, bytes: Uint8Array): SendFile {
  const c = checkFile(name, bytes);
  if (!c.ok) throw new Error(`can't attach ${cleanFileName(name)}: ${c.reason}`);
  return { name: c.name, type: c.type, sha256: sha256Hex(bytes), size: bytes.length, b64: b64(bytes) };
}

/**
 * Reads the file another device put in a message, checked as if it were sent from here (size, type by content, hash). Null for
 * anything that does not pass: the message is still shown, without its file.
 */
export function parseAttachment(raw: unknown): { ref: FileRef; bytes: Uint8Array } | null {
  const f = raw as Partial<FileRef & { b64: string }> | null;
  if (!f || typeof f !== "object" || typeof f.name !== "string" || typeof f.b64 !== "string" || typeof f.sha256 !== "string") return null;
  if (f.b64.length > B64_MAX) return null;
  const bytes = unb64(f.b64);
  const c = checkFile(f.name, bytes);
  if (!c.ok || c.type !== f.type || sha256Hex(bytes) !== f.sha256) return null;
  return { ref: { name: c.name, type: c.type, sha256: f.sha256, size: bytes.length }, bytes };
}

/** Keeps the file of a message (sent or received) under peers/files when it passes every check; null when there is none or it fails. */
export function keepAttachment(data: unknown, dir = appDir()): FileRef | null {
  const got = parseAttachment((data as { file?: unknown } | null | undefined)?.file);
  if (!got) return null;
  storeFile(got.bytes, dir);
  return got.ref;
}

/** The file the owner attached in a request body ({ name, b64 }); throws with the reason when it is malformed, too big or not allowed. */
export function attachmentFromBody(raw: unknown): SendFile {
  const f = raw as { name?: unknown; b64?: unknown } | null;
  if (!f || typeof f !== "object" || typeof f.name !== "string" || typeof f.b64 !== "string") throw new Error("file must be { name, b64 }");
  if (f.b64.length > B64_MAX || !/^[A-Za-z0-9+/]*={0,2}$/.test(f.b64)) throw new Error(`a file holds at most ${FILE_MAX / 1024} KiB, in base64`);
  return attachment(f.name, unb64(f.b64));
}

/** What the owner's GET by hash answers with: the content type comes from the bytes, never from a name a peer chose. */
export type ServedType = "image/png" | "image/jpeg" | "text/plain; charset=utf-8";
/** A stored file for the owner's GET by hash: only while its bytes still match the hash, are at most FILE_MAX, and are a png, jpeg or text. */
export function serveFile(sha: string, dir = appDir()): { bytes: Uint8Array; type: ServedType } | null {
  const path = filePath(sha, dir);
  if (!existsSync(path) || statSync(path).size > FILE_MAX) return null; // never read a file bigger than any we keep
  const bytes = new Uint8Array(readFileSync(path));
  if (bytes.length > FILE_MAX || sha256Hex(bytes) !== sha) return null;
  const kind = sniff(bytes);
  return kind === "png" ? { bytes, type: "image/png" } : kind === "jpeg" ? { bytes, type: "image/jpeg" } : kind === "text" ? { bytes, type: "text/plain; charset=utf-8" } : null;
}

/** Checked references, keyed by the whole file part: a thread re-read every few seconds decodes and sha256-checks each file once. */
const REF_CACHE_MAX = 500;
const refCache = new Map<string, FileRef | null>();
/** parseAttachment's reference, remembered: the same file part is checked once per process (a fast hash of all of it is the key). */
export function attachmentRef(raw: unknown): FileRef | null {
  const f = raw as Partial<FileRef & { b64: string }> | null;
  if (!f || typeof f !== "object" || typeof f.b64 !== "string") return null;
  const key = `${String(f.sha256)}\0${String(f.name)}\0${String(f.type)}\0${Bun.hash(f.b64).toString(36)}`;
  if (refCache.has(key)) return refCache.get(key)!;
  const ref = parseAttachment(f)?.ref ?? null;
  if (refCache.size >= REF_CACHE_MAX) refCache.delete(refCache.keys().next().value!);
  refCache.set(key, ref);
  return ref;
}

/** A file stored this recently is never pruned: its message may still be on its way into the database (store, then record). */
export const PRUNE_FILE_MIN_AGE_MS = 3_600_000;

/**
 * Deletes stored files no kept message points to any more (their messages were pruned or never stored); `keep` lists the hashes
 * still referenced. A write in flight (*.tmp) and a file younger than PRUNE_FILE_MIN_AGE_MS stay. Returns how many went.
 */
export function pruneFiles(keep: ReadonlySet<string>, dir = appDir(), now = Date.now()): number {
  const folder = filesDir(dir);
  if (!existsSync(folder)) return 0;
  let n = 0;
  for (const name of readdirSync(folder)) {
    if (keep.has(name) || name.endsWith(".tmp")) continue;
    const st = statSync(join(folder, name), { throwIfNoEntry: false });
    if (!st || now - st.mtimeMs < PRUNE_FILE_MIN_AGE_MS) continue;
    rmSync(join(folder, name), { force: true });
    n++;
  }
  return n;
}

/** What a manager is told about a file in a message it is woken for: that it exists, not what it holds. `foreign`: it came from another device. */
export const attachmentNote = (ref: FileRef, foreign = true): string =>
  `[attached file "${ref.name}" (${ref.type}, ${ref.size} bytes)${foreign ? " from another device" : ""}; it is not opened for you. Ask the owner if you need it.]`;
