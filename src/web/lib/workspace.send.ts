import { useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { whyOf } from "./managers.client.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";

/** Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus attachments. */
export function useWorkspaceSend(id: string) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const send = (text: string, attachments?: { id: string }[], now = false) => {
    const key = crypto.randomUUID();
    setPending((l) => [...l, { key, text, ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    sendWorkspaceMessage(id, text, attachments, now).then((r) => patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) }), (e: unknown) => patch(key, { error: whyOf(e) }));
  };
  return { pending, send, dismiss: (key: string) => setPending((l) => l.filter((x) => x.key !== key)) };
}
