import { useRef, useState } from "react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { ManagersApiError, NotConfirmedError, sendUntilLanded, takeBack, whyOf } from "./managers.client.ts";
import type { DraftImage } from "./chat.draft.ts";
import { takeFocusLine } from "./companion.focus.ts";
import { sendWorkspaceMessage } from "./workspace.client.ts";
import { words } from "../../lang/lang.ts";

/** In place of the server's words, which name a socket path. */
const SAY = words({ hostOff: "Claude is not running." }, { hostOff: "Claude tidak berjalan." });

/** A sent image as the composer had it: its staged id and its name, enough to put it back. */
export type SentImage = DraftImage;

/**
 * Sends from this tab with "sending…" shown until the host echoes the message (same uuid). Like `useSessionActions.send`, plus
 * attachments. A failed one stays in the list: `retry` sends it again under the same uuid, `take` hands it back for editing.
 * `onHostOff`: it was not taken because the service that runs Claude is off.
 */
export function useWorkspaceSend(id: string, onHostOff?: (key: string) => void) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const hostOff = useRef(onHostOff);
  hostOff.current = onHostOff;
  /** How to send each listed message again, by key; `busy` while an ask is out, so a double click sends once. */
  const sends = useRef(new Map<string, { text: string; uuid: string; attachments?: SentImage[]; busy: boolean; go: () => Promise<boolean> }>());
  /** Messages he asked back, while the answer is out. */
  const asking = useRef(new Set<string>());
  const patch = (key: string, p: Partial<PendingSend>) => setPending((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const dismiss = (key: string) => { sends.current.delete(key); setPending((l) => l.filter((x) => x.key !== key)); };
  /**
   * Resolves true once the host accepted the message (or its outcome stayed unknown: it may have arrived), false when the send
   * failed. `landed` runs when a later `retry` gets it through (the composer's saved draft goes then). `uuid`: the id it was tried under before.
   */
  const send = (text: string, attachments?: SentImage[], now = false, question = false, dictated = false, landed?: () => void, uuid: string = crypto.randomUUID()): Promise<boolean> => {
    const key = crypto.randomUUID(); // `uuid` is kept across asks and retries: the host files one message per uuid, so it is never sent twice
    setPending((l) => [...l, { key, text, ...(attachments?.length ? { imageCount: attachments.length } : {}) }]);
    const context = takeFocusLine(text, dictated); // what the owner points at, taken once for every retry
    let retried = false;
    const go = () => sendUntilLanded(() => sendWorkspaceMessage(id, text, attachments, now, question, uuid, dictated, context)).then((r) => {
      patch(key, { uuid: r.uuid, ...(r.images ? { images: r.images } : {}) });
      if (retried) landed?.();
      return true;
    }, (e: unknown) => {
      retried = true;
      entry.busy = false;
      // Unconfirmed: keep the uuid so the message drops out of the list once the host echoes it.
      if (e instanceof NotConfirmedError) { patch(key, { uuid, error: whyOf(e), unconfirmed: true }); return true; } // true: the saved draft goes too, or it would come back and be sent a second time
      const off = e instanceof ManagersApiError && e.startHost;
      patch(key, { error: off ? SAY().hostOff : whyOf(e) });
      if (off) hostOff.current?.(key);
      return false;
    });
    const entry = { text, uuid, attachments, busy: true, go };
    sends.current.set(key, entry);
    return go();
  };
  const retry = (key: string) => {
    const s = sends.current.get(key);
    if (!s || s.busy) return;
    s.busy = true;
    patch(key, { error: undefined, unconfirmed: false });
    void s.go();
  };
  /** The failed message as it was, taken off the list (to be edited and sent as a new one). */
  const take = (key: string): { text: string; images: SentImage[]; uuid: string } | null => {
    const s = sends.current.get(key);
    if (!s || s.busy) return null;
    dismiss(key);
    return { text: s.text, images: s.attachments ?? [], uuid: s.uuid };
  };
  /** Asks the host for a sent message back. Resolves true once it will not run (then `take` works); else it stays in the list as it is. */
  const back = async (key: string): Promise<boolean> => {
    const s = sends.current.get(key);
    if (!s || asking.current.has(key)) return false;
    asking.current.add(key);
    patch(key, { back: "asking" });
    // Nobody answered: it may be gone or not, so neither is said and he can ask again.
    const got = await takeBack(id, s.uuid).then((yes) => (yes ? "done" as const : "read" as const), () => "failed" as const);
    asking.current.delete(key);
    if (got === "done") s.busy = false;
    patch(key, { back: got });
    return got === "done";
  };
  return { pending, send, dismiss, retry, take, back };
}
