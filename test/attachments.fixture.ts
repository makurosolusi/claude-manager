import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/attachments/attachments.blocks.ts";
import { putBlob, recordRows, type AttachmentRow } from "../src/attachments/attachments.store.ts";

// Shared builders for the chat-image storage tests: distinct image blobs, rows tied to sessions, and transcripts on disk.

export const DAY = 86_400_000;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"); // test-only 1x1 PNG

/** A distinct blob of `pad` extra bytes (still sniffs as PNG), stored; returns its sha and bytes. */
export function blob(pad: number): { sha: string; bytes: Buffer } {
  const bytes = Buffer.concat([PNG, Buffer.alloc(pad, 7)]);
  const sha = sha256Of(bytes);
  putBlob(sha, bytes);
  return { sha, bytes };
}

/** Records one image row of message `uuid` (index `idx`) for session `sid` and links it. */
export function image(sid: string, uuid: string, b: { sha: string; bytes: Buffer }, idx = 0, at = Date.now()): AttachmentRow {
  const r: AttachmentRow = { uuid, idx, manager_id: sid, session_id: sid, kind: "user", sha: b.sha, mime: "image/png", name: `${uuid}-${idx}.png`, bytes: b.bytes.byteLength, by: "loopback", at };
  recordRows([r]);
  return r;
}

/** Writes a transcript for session `sid` under project folder `project`, so the chat counts as present. */
export function transcript(claudeDir: string, sid: string, project = "-proj"): void {
  mkdirSync(join(claudeDir, "projects", project), { recursive: true });
  writeFileSync(join(claudeDir, "projects", project, `${sid}.jsonl`), "{}\n");
}

/** A test-only session id. */
export const sid = (n: number): string => `4b0cf840-1111-4222-8333-${String(n).padStart(12, "0")}`;
