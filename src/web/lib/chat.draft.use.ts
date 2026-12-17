import { useEffect, useRef } from "react";
import type { useAttachments } from "./workspace.attach.ts";
import { DraftSaver } from "./chat.draft.saver.ts";
import { DRAFT_SAVE_DELAY_MS, loadDraft, pruneDrafts } from "./chat.draft.ts";

let pruned = false;

/** The text a message box starts with: its saved draft. Also sweeps old drafts, once per page load. */
export function initialDraftText(key: string | undefined): string {
  if (!pruned) { pruned = true; pruneDrafts(); }
  return key ? loadDraft(key)?.text ?? "" : "";
}

/**
 * Keeps the message box's text and staged images saved under `key` (debounced, and on unmount and pagehide), puts the saved images
 * back on mount, and forgets the draft once a send succeeded. Without a `key` it does nothing.
 */
export function useChatDraft(key: string | undefined, text: string, attach: Pick<ReturnType<typeof useAttachments>, "items" | "restore">) {
  const images = attach.items.filter((a) => a.image && a.status === "done" && a.id).map((a) => ({ id: a.id!, name: a.name }));
  const saver = useRef<DraftSaver | null>(null);
  if (!saver.current && key) saver.current = new DraftSaver(key);
  const s = saver.current;

  useEffect(() => { if (s?.stored.images.length) attach.restore(s.stored.images); }, []);
  useEffect(() => {
    if (!s) return;
    s.update(text, images);
    const t = setTimeout(() => s.flush(), DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [JSON.stringify([text, images])]);
  useEffect(() => {
    const flush = () => s?.flush();
    addEventListener("pagehide", flush);
    return () => { removeEventListener("pagehide", flush); flush(); };
  }, []);

  return { hold: () => s?.hold(), sent: () => s?.sent() };
}
