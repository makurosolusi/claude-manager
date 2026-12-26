import type { TranscriptPage } from "../managers/transcript.read.ts";
import { refOfTombstone, tombstonesFor } from "./attachments.delete.ts";
import { linkRows, refOfRow, rowsFor } from "./attachments.store.ts";
import type { AttachmentRef } from "./attachments.types.ts";

// The history page with the durable store applied: a stored image wins over the transcript's copy (it has the file name and
// survives even when Claude's line does not carry the image), and a stored image whose blob is gone falls back to the
// transcript's copy, else shows why it is missing.

/**
 * The refs of message `id` by image index: a stored image (falling back to the transcript ref at its index when its blob is
 * gone), else a deleted image's tombstone (never the transcript copy), else the transcript's own ref at that index.
 */
function pick(rows: ReturnType<typeof rowsFor>, dead: ReturnType<typeof tombstonesFor>, id: string, fromTranscript: AttachmentRef[] | undefined): AttachmentRef[] | undefined {
  const stored = new Map((rows.get(id) ?? []).map((r) => [r.idx, r]));
  const gone = dead.get(id);
  if (!stored.size && !gone) return fromTranscript;
  const count = Math.max(fromTranscript?.length ?? 0, ...[...stored.keys(), ...(gone?.keys() ?? [])].map((i) => i + 1));
  return Array.from({ length: count }, (_, i): AttachmentRef | undefined => {
    const r = stored.get(i);
    const alt = fromTranscript?.[i];
    if (!r) return gone?.has(i) ? refOfTombstone(gone.get(i)!) : alt;
    const ref = refOfRow(r);
    return ref.missing && alt ? { ...alt, ...(ref.name ? { name: ref.name } : {}) } : ref;
  }).flatMap((x, idx) => (x ? [{ ...x, idx, ...(fromTranscript?.[idx]?.earlier ? { earlier: true } : {}) }] : [])); // the index, not the position: a gap shifts every later position
}

/** The stored images of each of these messages as the chat shows them (deleted and missing ones too); no transcript is read. */
export function storedImages(uuids: readonly string[]): Map<string, AttachmentRef[]> {
  const rows = rowsFor(uuids);
  const dead = tombstonesFor(uuids);
  return new Map(uuids.flatMap((u) => {
    const images = pick(rows, dead, u, undefined);
    return images?.length ? [[u, images] as const] : [];
  }));
}

/**
 * `page` with every owner image and tool image resolved against the store (one query for the page). The page's session is
 * linked to the stored messages it shows: a fork, a resume copy or an outside continue carries the parent's messages, and
 * their images must live as long as this chat does too.
 */
export function resolvePage(page: TranscriptPage, sessionId: string): TranscriptPage {
  const ids = page.items.flatMap((m) => [...(m.role === "user" ? [m.id] : []), ...(m.steps ?? []).map((s) => s.id)]);
  const rows = rowsFor(ids);
  const dead = tombstonesFor(ids);
  if (!rows.size && !dead.size) return page;
  if (rows.size) linkRows([...rows.keys()], sessionId);
  const items = page.items.map((m) => {
    const images = m.role === "user" ? pick(rows, dead, m.id, m.images) : m.images;
    const steps = m.steps?.map((s) => {
      const found = pick(rows, dead, s.id, s.images);
      return found?.length ? { ...s, images: found } : s;
    });
    return { ...m, ...(images?.length ? { images } : {}), ...(steps ? { steps } : {}) };
  });
  return { ...page, items };
}
