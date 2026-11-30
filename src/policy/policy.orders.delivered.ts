// Turns the host itself delivered to a manager (stall notes, resumes, policy answers, ...). A terminal manager records a
// paste as a typed human prompt, so the transcript check can't tell it from the owner. Two marks do, and neither filters
// words: every app turn opens with APP_MARK, and the host records its hash here before it is delivered.
//  - Orders: APP_MARK anywhere in a prompt orders nothing (policy.orders.detect.ts). Only the host builds the pasted text
//    and it puts the mark on last, so agent text inside can't strip it.
//  - Orders and revokes: the prompt hook ignores a prompt whose hash the host recorded. The mark alone never hides a
//    revoke, so a copied mark can't silence an owner's "jangan push". Only the host writes this file (the app-dir floor
//    keeps agents out), and a recorded hash matches that one app text only, never words the owner typed.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";

export const APP_MARK = "[claude-manager]";
/** Hashes kept per manager: far more than can be in flight between a delivery and its hook. */
const KEEP = 64;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const deliveredDir = () => join(appDir(), "host", "delivered");
const pathOf = (id: string): string | null => (ID_RE.test(id) ? join(deliveredDir(), `${id}.json`) : null);

/** The TUI may rewrap whitespace and wrap a long paste in `<pasted_content>`; neither changes whose text it is. */
const hashOf = (text: string): string =>
  createHash("sha256").update(text.replace(/<\/?pasted_content\b[^>]*>/gi, " ").replace(/\s+/g, " ").trim()).digest("hex");

/** `text` as an app turn: it opens with APP_MARK. */
export const markApp = (text: string): string => (text.startsWith(APP_MARK) ? text : `${APP_MARK} ${text}`);

function read(path: string): string[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((h) => typeof h === "string") : [];
  } catch {
    return []; // hand-broken: the next delivery rewrites it
  }
}

/** Records a turn the host is about to deliver to manager `id`. Throws on an I/O error. */
export function recordDelivered(id: string, text: string): void {
  const path = pathOf(id);
  if (!path) throw new Error("record delivered turn: bad manager id");
  assertTestWriteSafe(path);
  const hash = hashOf(text);
  const tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(deliveredDir(), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify([...read(path).filter((h) => h !== hash), hash].slice(-KEEP)), { mode: 0o600 });
  renameSync(tmp, path);
}

/** True when the host delivered exactly this prompt to manager `id`. */
export function wasDelivered(id: string | undefined, prompt: string): boolean {
  const path = id ? pathOf(id) : null;
  return !!path && read(path).includes(hashOf(prompt));
}

/** Removes the record of a forgotten manager. */
export function forgetDelivered(id: string): void {
  const path = pathOf(id);
  if (path) rmSync(path, { force: true });
}
