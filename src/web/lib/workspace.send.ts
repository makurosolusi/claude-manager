import { useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { NotConfirmedError, sendUntilLanded, whyOf } from "./managers.client.ts";
import type { DraftImage } from "./chat.draft.ts";
import { takeFocusLine } from "./companion.focus.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";

/** A sent image as the composer had it: its staged id and its name, enough to put it back. */
export type SentImage = DraftImage;

/** Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus attachments; a failed send hands its images to `onFailed` (back into the composer). */
export function useWorkspaceSend(id: string, onFailed?: (images: SentImage[]) => void) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  /** Resolves true once the host accepted the message (or its outcome stayed unknown: it may have arrived), false when the send failed. */
  const send = (text: string, attachments?: SentImage[], now = false, question = false, dictated = false): Promise<boolean> => {
    const key = crypto.randomUUID();
    const uuid = crypto.randomUUID(); // kept across asks: a send nobody answered is asked again under it, never sent twice
    setPending((l) => [...l, { key, text, ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    const context = takeFocusLine(); // what the owner points at (held from speech start, else now), taken once for every retry
    return sendUntilLanded(() => sendWorkspaceMessage(id, text, attachments, now, question, uuid, dictated, context)).then((r) => { patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) }); return true; }, (e: unknown) => {
      // Unconfirmed: keep the uuid so the message drops out of the list once the host echoes it, and keep the images (they may be in it).
      if (e instanceof NotConfirmedError) { patch(key, { uuid, error: whyOf(e), unconfirmed: true }); return true; } // true: the saved draft goes too, or it would come back and be sent a second time
      patch(key, { error: whyOf(e) });
      if (attachments?.length) onFailed?.(attachments);
      return false;
    });
  };
  return { pending, send, dismiss: (key: string) => setPending((l) => l.filter((x) => x.key !== key)) };
}
