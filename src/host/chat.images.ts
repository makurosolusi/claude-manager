import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eventImageOf, sha256Of } from "../attachments/attachments.blocks.ts";
import { linkMovedChats } from "../attachments/attachments.migrate.ts";
import { attachmentsDb, blobPath, carriedOf, linkedUuids, linkRows, markCarried, putBlob, recordAhead, recordRows, refOfRow, rowsFor, type AttachmentRow } from "../attachments/attachments.store.ts";
import type { AttachmentRef } from "../attachments/attachments.types.ts";
import type { PictureTag } from "../attachments/picture.marks.ts";
import { piecesOf } from "../tasks/matter.line.ts";
import { splitReply } from "../tasks/reply.line.ts";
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
  const tagged = fromUuids.filter((u) => found.has(u)).flatMap((u, m) => {
    const rows = found.get(u)!;
    const marks = o.again ? carriedOf(u) : undefined;
    const skip = Math.max(o.again?.earlier ?? 0, rows.filter((r) => marks?.has(r.sha)).length);
    return rows.map((r, i): Tagged => {
      const mark = marks?.get(r.sha);
      const at = mark ? { n: mark.n, earlier: mark.earlier } : o.again && i >= skip ? { n: i - skip + 1 } : { n: i + 1, earlier: m + 1 };
      return { r, tag: { ...(r.name ? { name: r.name } : {}), ...at } };
    });
  });
  return carry(tagged, o, log, now);
}

/**
 * The pictures of the messages he quotes in a "Discussing again" block (`text` opens with it), to go ahead of this
 * message's own: each message's own pictures only, oldest message first, a picture once, at most `max`.
 */
export function quotedImages(text: string, o: { uuid: string; managerId: string; sessionId: string }, max: number, log: (m: string) => void, now = Date.now()): ImageBlock[] | undefined {
  const reply = splitReply(text).reply;
  if (!reply?.matter) return undefined;
  const ids = piecesOf(reply.quote).filter((p) => p.mine).map((p) => p.id);
  const found = rowsFor(ids);
  // One he attached again goes once, as his new one.
  const seen = new Set((rowsFor([o.uuid]).get(o.uuid) ?? []).map((r) => r.sha));
  let messages = 0;
  const tagged = ids.flatMap((u) => {
    const carried = carriedOf(u);
    const own = (found.get(u) ?? []).filter((r) => r.kind === "user" && !carried.has(r.sha));
    const fresh = own.map((r, i) => ({ r, n: i + 1 })).filter(({ r }) => !seen.has(r.sha) && !!seen.add(r.sha));
    if (!fresh.length) return [];
    const earlier = ++messages;
    return fresh.map(({ r, n }): Tagged => ({ r, tag: { ...(r.name ? { name: r.name } : {}), n, earlier } }));
  });
  return carry(tagged, o, log, now, max);
}

type Tagged = { r: AttachmentRow; tag: PictureTag };

/** `tagged` as blocks under `o.uuid`, recorded ahead of its own; a blob that is gone and what is over `max` are logged and left out. */
function carry(tagged: readonly Tagged[], o: { uuid: string; managerId: string; sessionId: string }, log: (m: string) => void, now: number, max = Infinity): ImageBlock[] | undefined {
  const there = tagged.filter(({ r }) => {
    if (existsSync(blobPath(r.sha))) return true;
    log(`manager ${o.managerId}: image ${r.idx + 1} of message ${r.uuid} is gone from the store; resent without it`);
    return false;
  });
  const kept = there.slice(0, max);
  if (kept.length < there.length) log(`manager ${o.managerId}: message ${o.uuid} takes ${kept.length} of ${there.length} earlier pictures, ${there.length - kept.length} left out (limit reached)`);
  if (!kept.length) return undefined;
  // A turn that only goes out again (a waiting message) has these rows already.
  if (!kept.every(({ r }) => r.uuid === o.uuid)) {
    recordAhead(o.uuid, kept.map(({ r }) => ({ ...r, uuid: o.uuid, manager_id: o.managerId, session_id: o.sessionId, at: now })));
    markCarried(o.uuid, kept.flatMap(({ r, tag }) => (tag.earlier ? [{ sha: r.sha, n: tag.n!, earlier: tag.earlier }] : [])));
  }
  return kept.map(({ r, tag }) => ({ type: "image", source: { type: "base64", media_type: r.mime, data: readFileSync(blobPath(r.sha)).toString("base64") }, tag }));
}

/** The stored pictures of message `uuid` as the chat shows them, the carried ones marked. */
export function sentRefs(uuid: string): AttachmentRef[] {
  const carried = carriedOf(uuid);
  return (rowsFor([uuid]).get(uuid) ?? []).map((r) => ({ ...refOfRow(r), ...(carried.has(r.sha) ? { earlier: true } : {}) }));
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
