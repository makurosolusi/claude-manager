import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { b64, unb64 } from "./peers.crypto.ts";
import { ensurePeersDir, peersDir } from "./peers.identity.ts";

// Small files sent inside a chat message (inline, so the relay and its 64 KiB envelope stay as they are). Only png, jpg, txt, md
// and json up to 32 KiB, and the content must be what the name says: a ".png" that is not a PNG is refused. Received files are
// kept under <app dir>/peers/files/<sha256> (file 0600, folder 0700). Everything here came from another device: a manager is told
// a file exists, never handed its bytes unasked, and nothing is ever rendered as HTML; an image is shown only as a data URL after
// its bytes were checked.

export const FILE_MAX = 32 * 1024;
export const FILE_NAME_MAX = 120;
export type FileType = "image/png" | "image/jpeg" | "text/plain" | "text/markdown" | "application/json";
export const TYPE_OF_EXT: Readonly<Record<string, FileType>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", txt: "text/plain", md: "text/markdown", json: "application/json" };
const IMAGE_TYPES: readonly FileType[] = ["image/png", "image/jpeg"];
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

/** One clean line for a file name: no folders, no control characters, at most FILE_NAME_MAX characters. */
export const cleanFileName = (name: string): string =>
  (name.split(/[\\/]/).pop() ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(-FILE_NAME_MAX);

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
  if (!existsSync(path)) writeFileSync(path, bytes, { mode: 0o600 });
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

/** An image as a data URL for an <img>: only png or jpeg bytes that really are one. Never for text, never for anything else. */
export function imageDataUrl(type: FileType, bytes: Uint8Array): string | null {
  if (!IMAGE_TYPES.includes(type)) return null;
  const kind = sniff(bytes);
  if ((type === "image/png" && kind !== "png") || (type === "image/jpeg" && kind !== "jpeg")) return null;
  return `data:${type};base64,${b64(bytes)}`;
}

/** A file as the owner's thread view shows it: an image as a checked data URL, a text file as plain text; null bytes when the stored copy is gone or changed. */
export interface FileView { name: string; type: FileType; size: number; image?: string; text?: string; missing?: boolean }
export function fileView(ref: FileRef, dir = appDir()): FileView {
  const base = { name: ref.name, type: ref.type, size: ref.size };
  const bytes = readStoredFile(ref, dir);
  if (!bytes) return { ...base, missing: true };
  const image = imageDataUrl(ref.type, bytes);
  return image ? { ...base, image } : { ...base, text: new TextDecoder().decode(bytes) };
}

/** What a manager is told about a file in a message it is woken for: that it exists, not what it holds. */
export const attachmentNote = (ref: FileRef): string =>
  `[attached file "${ref.name}" (${ref.type}, ${ref.size} bytes) from another device; it is not opened for you. Ask the owner if you need it.]`;
