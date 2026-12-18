import { useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { whyOf } from "./managers.client.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";

/** A sent image as the composer had it: its staged id and its name, enough to put it back. */
export type SentImage = { id: string; name?: string };

/** Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus attachments; a failed send hands its images to `onFailed` (back into the composer). */
export function useWorkspaceSend(id: string, onFailed?: (images: SentImage[]) => void) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  /** Resolves true once the host accepted the message, false when the send failed. */
  const send = (text: string, attachments?: SentImage[], now = false, question = false): Promise<boolean> => {
    const key = crypto.randomUUID();
    setPending((l) => [...l, { key, text, ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    return sendWorkspaceMessage(id, text, attachments, now, question).then((r) => { patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) }); return true; }, (e: unknown) => {
      patch(key, { error: whyOf(e) });
      if (attachments?.length) onFailed?.(attachments);
      return false;
    });
  };
  return { pending, send, dismiss: (key: string) => setPending((l) => l.filter((x) => x.key !== key)) };
}
