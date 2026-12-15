import type { TranscriptPage } from "../managers/transcript.read.ts";
import { linkRows, refOfRow, rowsFor } from "./attachments.store.ts";
import type { AttachmentRef } from "./attachments.types.ts";

// The history page with the durable store applied: a stored image wins over the transcript's copy (it has the file name and
// survives even when Claude's line does not carry the image), and a stored image whose blob is gone falls back to the
// transcript's copy, else shows why it is missing.

/** Stored refs for `id`, each falling back to the transcript ref at the same index when its blob is gone. */
function pick(rows: ReturnType<typeof rowsFor>, id: string, fromTranscript: AttachmentRef[] | undefined): AttachmentRef[] | undefined {
  const stored = rows.get(id);
  if (!stored) return fromTranscript;
  return stored.map((r, i) => {
    const ref = refOfRow(r);
    const alt = fromTranscript?.[i];
    return ref.missing && alt ? { ...alt, ...(ref.name ? { name: ref.name } : {}) } : ref;
  });
}

/**
 * `page` with every owner image and tool image resolved against the store (one query for the page). The page's session is
 * linked to the stored messages it shows: a fork, a resume copy or an outside continue carries the parent's messages, and
 * their images must live as long as this chat does too.
 */
export function resolvePage(page: TranscriptPage, sessionId: string): TranscriptPage {
  const ids = page.items.flatMap((m) => [...(m.role === "user" ? [m.id] : []), ...(m.steps ?? []).map((s) => s.id)]);
  const rows = rowsFor(ids);
  if (!rows.size) return page;
  linkRows([...rows.keys()], sessionId);
  const items = page.items.map((m) => {
    const images = m.role === "user" ? pick(rows, m.id, m.images) : m.images;
    const steps = m.steps?.map((s) => {
      const found = pick(rows, s.id, s.images);
      return found?.length ? { ...s, images: found } : s;
    });
    return { ...m, ...(images?.length ? { images } : {}), ...(steps ? { steps } : {}) };
  });
  return { ...page, items };
}
