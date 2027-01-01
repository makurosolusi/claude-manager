import { useEffect, useRef, useState } from "react";
import { withPasted } from "../../attachments/pasted.text.ts";
import { draftOf, type useAttachments } from "./workspace.attach.ts";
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
 * `onAdded`: the box shows again and others put these words into its draft meanwhile; they belong after what it holds.
 */
export function useChatDraft(key: string | undefined, text: string, attach: Pick<ReturnType<typeof useAttachments>, "items" | "restore">, pasted: readonly string[] = [], onAdded?: (words: string) => void) {
  // The cards go in after the marks are renumbered: what he pasted is never rewritten.
  const typed = draftOf(text, attach.items);
  const box = { ...typed, text: withPasted(typed.text, pasted) };
  const saver = useRef<DraftSaver | null>(null);
  if (!saver.current && key) saver.current = new DraftSaver(key);
  const s = saver.current;
  const [unkept, setUnkept] = useState(false);
  const save = () => { s?.flush(); setUnkept(s?.unkept ?? false); };

  // Once: a hidden page that shows again must not bring back pictures he has since removed or sent.
  const restored = useRef(false);
  useEffect(() => {
    if (!restored.current && s?.stored.images.length) attach.restore(s.stored.images);
    restored.current = true;
  }, []);
  useEffect(() => {
    if (!s) return;
    s.update(box.text, box.images);
    const t = setTimeout(save, DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [JSON.stringify(box)]);
  useEffect(() => {
    const added = s?.added();
    if (added) onAdded?.(added);
    addEventListener("pagehide", save);
    return () => { removeEventListener("pagehide", save); save(); };
  }, []);

  // An empty box has nothing to lose, also before the next save.
  return { hold: () => { s?.hold(); setUnkept(false); }, sent: () => s?.sent(), unkept: unkept && (box.text !== "" || box.images.length > 0) };
}
