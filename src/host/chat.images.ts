import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eventImageOf, sha256Of } from "../attachments/attachments.blocks.ts";
import { linkMovedChats } from "../attachments/attachments.migrate.ts";
import { attachmentsDb, blobPath, linkedUuids, linkRows, putBlob, recordAhead, recordRows, refOfRow, rowsFor, type AttachmentRow } from "../attachments/attachments.store.ts";
import type { AttachmentRef } from "../attachments/attachments.types.ts";
import { MAX_TOOL_IMAGE_BYTES } from "../workspace.limits.ts";
import { imageBlocks, uploadsDir, type ImageBlock } from "./chat.attachments.ts";
import type { MapState, UiEvent } from "./chat.events.ts";

// The host side of the durable image store: every image the owner sends, and every image a tool returns, is copied out of
// the 24 h staging area (or the event) into the blob store and tied to its message, so a reload, a resume or a resend finds it.

/** Largest tool image kept (a browser screenshot): the model takes none larger; a larger one stays in the transcript only. */
export const TOOL_IMAGE_MAX_BYTES = MAX_TOOL_IMAGE_BYTES;

/** Who and where a sent message belongs to. `by`: "loopback", a paired device id, or "owner". */
export interface SentMeta { uuid: string; managerId: string; sessionId: string; by: string }

/** File name the upload route kept next to a staged image, if any. */
export const stagedNamePath = (id: string, dir = uploadsDir()) => join(dir, `${id}.name`);
const stagedName = (id: string, dir: string): string | null => {
  const p = stagedNamePath(id, dir);
  return existsSync(p) ? readFileSync(p, "utf8").trim() || null : null;
};

/** Reads the staged images (all checks of `imageBlocks`), stores each as a blob with a row for this message, and returns the blocks to send plus the refs the page shows. */
export async function storeSent(ids: readonly string[], meta: SentMeta, dir = uploadsDir(), now = Date.now()): Promise<{ blocks: ImageBlock[]; refs: AttachmentRef[] }> {
  const blocks = await imageBlocks(ids, dir);
  const rows: AttachmentRow[] = blocks.map((b, idx) => {
    const bytes = Buffer.from(b.source.data, "base64");
    const sha = sha256Of(bytes);
    putBlob(sha, bytes);
    return { uuid: meta.uuid, idx, manager_id: meta.managerId, session_id: meta.sessionId, kind: "user", sha, mime: b.source.media_type, name: stagedName(ids[idx]!, dir), bytes: bytes.byteLength, by: meta.by, at: now };
  });
  recordRows(rows);
  return { blocks: blocks.map((b, i) => ({ ...b, ...(rows[i]!.name ? { tag: { name: rows[i]!.name! } } : {}) })), refs: rows.map(refOfRow) };
}

/** Stores the images a chat event carries (a tool result's, or an echoed turn's that the send path did not store). Throws on a write failure; the caller logs it. */
export function keepEventImages(managerId: string, sessionId: string, e: UiEvent, now = Date.now()): void {
  if ((e.type !== "user" && e.type !== "tool_result") || !e.images?.some((i) => i.data)) return;
  const user = e.type === "user";
  const rows = e.images.flatMap((img, idx): AttachmentRow[] => {
    if (!img.data || img.size > TOOL_IMAGE_MAX_BYTES) return [];
    putBlob(img.key, Buffer.from(img.data, "base64"));
    return [{ uuid: user ? e.uuid : e.toolUseId, idx, manager_id: managerId, session_id: sessionId, kind: user ? "user" : "tool", sha: img.key, mime: img.mime, name: null, bytes: img.size, by: user ? "owner" : "tool", at: now }];
  });
  recordRows(rows);
}

/**
 * The stored images of earlier turns (`fromUuids`, oldest first) as blocks for a resend under `uuid`, re-recorded under it so the
 * resent turn shows them too, recorded ahead of the turn's own new images (the blocks go first too). A blob that is gone is logged and left out. Undefined when none of them had images.
 * `again`: the same turn goes out once more, so its images are its own, but for the first `again.earlier` it had carried itself; else all are labelled as an earlier message's.
 */
export function resendImages(fromUuids: readonly string[], o: { uuid: string; managerId: string; sessionId: string; again?: { earlier: number } }, log: (m: string) => void, now = Date.now()): ImageBlock[] | undefined {
  const found = rowsFor(fromUuids);
  const tagged = fromUuids.filter((u) => found.has(u)).flatMap((u, m) => found.get(u)!.map((r, i) => ({ r, tag: {
    ...(r.name ? { name: r.name } : {}), ...(o.again && i >= o.again.earlier ? { n: i - o.again.earlier + 1 } : { n: i + 1, earlier: m + 1 }),
  } })));
  const kept = tagged.filter(({ r }) => {
    if (existsSync(blobPath(r.sha))) return true;
    log(`manager ${o.managerId}: image ${r.idx + 1} of message ${r.uuid} is gone from the store; resent without it`);
    return false;
  });
  if (!kept.length) return undefined;
  recordAhead(o.uuid, kept.map(({ r }) => ({ ...r, uuid: o.uuid, manager_id: o.managerId, session_id: o.sessionId, at: now })));
  return kept.map(({ r, tag }) => ({ type: "image", source: { type: "base64", media_type: r.mime, data: readFileSync(blobPath(r.sha)).toString("base64") }, tag }));
}

/** A chat moved to a new session (/clear, a resume under another id): the new one shows the old one's messages too, so it links them. */
export const followSession = (from: string, to: string): void => linkRows(linkedUuids(from), to);

/** At host start: links, once, the earlier sessions of chats that moved session before the links existed (logged, never fatal). */
export function linkMovedChatsOnce(chats: readonly { id: string; sessionId?: string }[], log: (m: string) => void): void {
  try {
    const n = linkMovedChats(attachmentsDb(), chats);
    if (n) log(`attachments: linked ${n} image message(s) of earlier sessions to their chats' current sessions`);
  } catch (err) {
    log(`attachments: linking earlier sessions' images failed, the next host start retries: ${(err as Error).message}`);
  }
}

/** Notes a written turn's image refs (with the owner's file names) on the child's map state, for its echo; the blocks' own hashes when the store has no rows. */
export function noteSentImages(st: MapState, uuid: string, blocks: readonly ImageBlock[]): void {
  const rows = rowsFor([uuid]).get(uuid);
  const earlier = blocks.filter((b) => b.tag?.earlier).length; // these come first, in the rows and in the blocks
  const refs = (rows ? rows.map((r) => ({ key: r.sha, mime: r.mime, size: r.bytes, ...(r.name ? { name: r.name } : {}) }))
    : blocks.map((b) => { const { data: _sent, ...ref } = eventImageOf({ mime: b.source.media_type, data: b.source.data }); return ref; }))
    .map((ref, i) => (i < earlier ? { ...ref, earlier: true } : ref));
  (st.sent ??= {})[uuid] = refs;
}

/** Of `uuids`, those with stored images (a requeued note only carries images for these). */
export const withImages = (uuids: readonly string[]): string[] => {
  const found = rowsFor(uuids);
  return uuids.filter((u) => found.has(u));
};
