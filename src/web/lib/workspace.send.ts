import { useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { whyOf } from "./managers.client.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";

/** Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus attachments. */
export function useWorkspaceSend(id: string) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const drop = (key: string) => setPending((l) => l.filter((x) => x.key !== key));
  /** `now`: stop the running turn first. The uuid is known up front, so a held message never shows as "sending…" next to its queue row. */
  const send = (text: string, attachments?: { id: string }[], now = false) => {
    const [key, uuid] = [crypto.randomUUID(), crypto.randomUUID()];
    setPending((l) => [...l, { key, text, uuid }]);
    sendWorkspaceMessage(id, text, attachments, { uuid, now }).then((r) => { if (r.queued) drop(key); }, (e: unknown) => patch(key, { error: whyOf(e) }));
  };
  return { pending, send, dismiss: drop };
}
